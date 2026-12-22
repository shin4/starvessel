use super::*;
wire!(AnthropicMessages);

// Required by the API, and shared with thinking. Every Claude 4 or later model accepts this much.
// Override with `extra_body.max_tokens`.
fn default_max_tokens(model: &str) -> u32 {
    if model.contains("claude-3") {
        4096
    } else {
        32_000
    }
}

pub(super) fn body(p: &ProviderProfile, r: &LlmRequest) -> Value {
    let mut messages: Vec<Value> = Vec::new();
    for m in &r.messages {
        match m {
            LlmMessage::User(text) => messages.push(json!({"role":"user","content":text})),
            LlmMessage::ToolResult { id, output, .. } => {
                let result = json!({"type":"tool_result","tool_use_id":id,"content":output});
                if let Some(parts) = messages
                    .last_mut()
                    .filter(|m| m["role"] == "user")
                    .and_then(|m| m["content"].as_array_mut())
                {
                    parts.push(result);
                } else {
                    messages.push(json!({"role":"user","content":[result]}));
                }
            }
            LlmMessage::Assistant {
                text,
                thought,
                tool_calls,
            } => {
                let mut content = Vec::new();
                for (_, thinking, signature) in signed_blocks(p, thought, "signature") {
                    content
                        .push(json!({"type":"thinking","thinking":thinking,"signature":signature}));
                }
                if !text.is_empty() {
                    content.push(json!({"type":"text","text":text}));
                }
                for t in tool_calls {
                    content.push(json!({"type":"tool_use","id":t.id,"name":t.name,"input":t.args}));
                }
                if !content.is_empty() {
                    messages.push(json!({"role":"assistant","content":content}));
                }
            }
        }
    }
    let mut b = json!({"model":r.model,"max_tokens":r.max_tokens.unwrap_or_else(|| default_max_tokens(&r.model)),"stream":true,"messages":messages});
    optional(&mut b, "temperature", r.temperature);
    if let Some(t) = &r.thinking {
        b["thinking"] = if t.enabled {
            json!({"type":"enabled","budget_tokens":t.budget_tokens.unwrap_or(1024)})
        } else {
            json!({"type":"disabled"})
        };
    }
    if !r.tools.is_empty() {
        b["tools"] = Value::Array(r.tools.iter().map(|t| {
            json!({"name":t.name,"description":t.description,"input_schema":t.parameters})
        }).collect());
    }
    let cache = json!({"type":"ephemeral","ttl":p.cache_ttl});
    let slots = match p.cache_mode {
        CacheMode::AutoHybrid => {
            b["cache_control"] = cache.clone();
            3
        }
        CacheMode::Explicit => 4,
        CacheMode::Off => 0,
    };
    if !r.system.is_empty() {
        let mut system: Vec<_> = r
            .system
            .iter()
            .map(|s| json!({"type":"text","text":s.text}))
            .collect();
        for (block, _) in system
            .iter_mut()
            .zip(&r.system)
            .rev()
            .filter(|(_, s)| s.cacheable)
            .take(slots)
        {
            block["cache_control"] = cache.clone();
        }
        b["system"] = Value::Array(system);
    }
    b
}

pub(crate) fn frame(s: &mut State, v: &Value) -> Result<(), LlmError> {
    let i = index(&v["index"]);
    let d = &v["delta"];
    match string(&v["type"]) {
        "message_start" => s.usage(&v["message"]["usage"]),
        "content_block_start" => {
            let b = &v["content_block"];
            let kind = string(&b["type"]);
            if s.block.replace((i, kind.into())).is_some() {
                return Err(LlmError::Protocol);
            }
            match kind {
                "text" => s.text(string(&b["text"])),
                "thinking" => {
                    s.thought(
                        i,
                        string(&b["thinking"]),
                        "signature",
                        string(&b["signature"]),
                    );
                }
                "tool_use" => {
                    let args = &b["input"];
                    let raw = if args.is_object() && args != &json!({}) {
                        args.to_string()
                    } else {
                        String::new()
                    };
                    s.tool(i, string(&b["id"]), string(&b["name"]), &raw, false);
                }
                _ => {}
            }
        }
        "content_block_delta" | "content_block_stop" => {
            let Some((idx, kind)) = s.block.as_ref() else {
                return Err(LlmError::Protocol);
            };
            if *idx != i {
                return Err(LlmError::Protocol);
            }
            if v["type"] == "content_block_stop" {
                if kind == "tool_use" {
                    s.end_tool(i);
                }
                s.block = None;
            } else {
                match (kind.as_str(), string(&d["type"])) {
                    ("text", "text_delta") => s.text(string(&d["text"])),
                    ("thinking", "thinking_delta") => {
                        s.thought(i, string(&d["thinking"]), "signature", "")
                    }
                    ("thinking", "signature_delta") => {
                        s.thought(i, "", "signature", string(&d["signature"]))
                    }
                    ("tool_use", "input_json_delta") => s.tool(
                        i,
                        "",
                        "",
                        d["partial_json"].as_str().ok_or(LlmError::Protocol)?,
                        false,
                    ),
                    ("tool_use", _) => return Err(LlmError::Protocol),
                    _ => {}
                }
            }
        }
        "message_delta" => {
            if let Some(reason) = d["stop_reason"].as_str() {
                s.finish(reason);
            }
            s.usage(&v["usage"]);
        }
        "message_stop" => s.done = true,
        "ping" => {}
        _ => {}
    }
    Ok(())
}
