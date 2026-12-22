use super::*;
wire!(OpenAiChat);

fn tool_id(c: &OpenAiChatCompat, id: &str) -> String {
    if c.requires_mistral_tool_ids
        && (id.len() != 9 || !id.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        // Use the whole ID so calls with a common prefix remain distinct.
        let hash = id
            .bytes()
            .fold(0u64, |n, b| n.wrapping_mul(131).wrapping_add(b.into()));
        format!("{:09x}", hash & 0xfffffffff)
    } else if c.normalize_tool_call_ids {
        id.chars()
            .take(64)
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || ch == '-' {
                    ch
                } else {
                    '_'
                }
            })
            .collect()
    } else {
        id.to_owned()
    }
}

fn push(messages: &mut Vec<Value>, role: &str, text: &str, merge: bool) {
    if let Some(last) = messages.last_mut().filter(|m| merge && m["role"] == role) {
        last["content"] = json!(format!("{}\n{text}", string(&last["content"])));
    } else {
        messages.push(json!({"role":role,"content":text}));
    }
}

fn messages(p: &ProviderProfile, r: &LlmRequest) -> Vec<Value> {
    let c = &p.compat;
    let mut out = Vec::new();
    let role = if c.supports_developer_role {
        "developer"
    } else {
        "system"
    };
    for s in &r.system {
        push(&mut out, role, &s.text, c.merge_consecutive_system_messages);
    }
    for message in &r.messages {
        match message {
            LlmMessage::User(text) => {
                if c.requires_assistant_after_tool_result
                    && out.last().is_some_and(|m| m["role"] == "tool")
                {
                    push(&mut out, "assistant", "OK", false);
                }
                push(&mut out, "user", text, c.merge_consecutive_user_messages);
            }
            LlmMessage::ToolResult { id, name, output } => {
                let mut m = json!({"role":"tool","tool_call_id":tool_id(c,id),"content":output});
                if c.requires_tool_result_name {
                    m["name"] = json!(name);
                }
                out.push(m);
            }
            LlmMessage::Assistant {
                text,
                thought,
                tool_calls,
            } => {
                let mut m = json!({"role":"assistant"});
                if !text.is_empty() || !c.drop_empty_assistant_content {
                    m["content"] = json!(text);
                }
                if c.requires_reasoning_content_on_assistant_messages {
                    m["reasoning_content"] = json!("");
                }
                if let Some(o) = matching(p, thought).filter(|_| c.preserve_reasoning_in_history) {
                    if c.requires_thinking_as_text || o.kind == "inline" {
                        m["content"] = json!(format!("<think>{}</think>{text}", o.payload));
                    } else if o.kind == "reasoning"
                        && !c.requires_reasoning_content_on_assistant_messages
                    {
                        m["reasoning"] = json!(o.payload);
                    } else {
                        m["reasoning_content"] = json!(o.payload);
                    }
                }
                if !tool_calls.is_empty() {
                    m["tool_calls"] = Value::Array(
                        tool_calls
                            .iter()
                            .map(|t| {
                                let args = if c.tool_arguments_as_string {
                                    json!(t.args.to_string())
                                } else {
                                    t.args.clone()
                                };
                                json!({
                                    "id":tool_id(c,&t.id), "type":"function",
                                    "function":{"name":t.name,"arguments":args}
                                })
                            })
                            .collect(),
                    );
                }
                out.push(m);
            }
        }
    }
    out
}

pub(super) fn body(p: &ProviderProfile, r: &LlmRequest) -> Value {
    let c = &p.compat;
    let mut b = json!({"model":r.model,"messages":messages(p,r),"stream":true});
    if c.supports_store {
        b["store"] = json!(false);
    }
    if c.send_max_tokens {
        optional(&mut b, &c.max_tokens_field, r.max_tokens);
    }
    if c.send_temperature {
        optional(&mut b, "temperature", r.temperature);
    }
    if c.supports_prompt_cache_key {
        optional(&mut b, "prompt_cache_key", r.prompt_cache_key.as_ref());
    }
    if c.supports_stream_options && c.supports_usage_in_streaming {
        b["stream_options"] = json!({"include_usage":true});
    }
    if let Some(t) = &r.thinking {
        if c.supports_reasoning_effort && t.enabled {
            optional(&mut b, "reasoning_effort", t.effort.as_ref());
        }
        if c.supports_enable_thinking {
            b["enable_thinking"] = json!(t.enabled);
        }
        match c.thinking_format.as_str() {
            "deepseek" | "kimi" | "glm" | "zai" => {
                b["thinking"] = json!({"type":if t.enabled {"enabled"} else {"disabled"}})
            }
            "openrouter" => b["reasoning"] = json!({"enabled":t.enabled}),
            _ => {}
        }
    }
    if !r.tools.is_empty() || !c.strip_tool_choice_when_empty {
        b["tool_choice"] = json!("auto");
    }
    if !r.tools.is_empty() {
        b["tools"] = Value::Array(
            r.tools
                .iter()
                .map(|t| {
                    let mut f = json!(t);
                    if c.supports_strict_mode {
                        f["strict"] = json!(true);
                    }
                    json!({"type":"function","function":f})
                })
                .collect(),
        );
        if c.zai_tool_stream {
            b["tool_stream"] = json!(true);
        }
        if c.supports_parallel_tool_calls {
            b["parallel_tool_calls"] = json!(true);
        }
    }
    b
}

// Hold only a possible tag prefix across chunks. Never split a UTF-8 character.
fn inline(s: &mut State, text: &str, flush: bool) {
    s.pending.push_str(text);
    let buffer = std::mem::take(&mut s.pending);
    let mut rest = buffer.as_str();
    loop {
        let tag = if s.thinking { "</think>" } else { "<think>" };
        let (prefix, next) = match rest.split_once(tag) {
            Some((prefix, next)) => (prefix, Some(next)),
            None => {
                let n = if flush {
                    0
                } else {
                    (1..tag.len())
                        .rev()
                        .find(|&n| rest.ends_with(&tag[..n]))
                        .unwrap_or(0)
                };
                let (prefix, tail) = rest.split_at(rest.len() - n);
                s.pending.push_str(tail);
                (prefix, None)
            }
        };
        if s.thinking {
            s.thought(0, prefix, "inline", prefix);
        } else {
            s.text(prefix);
        }
        let Some(next) = next else { break };
        s.thinking = !s.thinking;
        rest = next;
    }
}

pub(crate) fn frame(s: &mut State, v: &Value) -> Result<(), LlmError> {
    let choice = &v["choices"][0];
    let d = &choice["delta"];
    for key in ["reasoning_content", "reasoning", "reasoning_text"] {
        if let Some(text) = d[key].as_str().filter(|t| !t.is_empty()) {
            s.thought(0, text, key, text);
            break;
        }
    }
    let text = string(&d["content"]);
    if s.compat.parse_inline_think_tags {
        inline(s, text, choice["finish_reason"].is_string());
    } else {
        s.text(text);
    }
    let alone = items(&d["tool_calls"]).count() == 1;
    for (pos, call) in items(&d["tool_calls"]).enumerate() {
        let f = &call["function"];
        let id = string(&call["id"]);
        let i = call["index"]
            .as_u64()
            .map_or_else(|| s.slot(pos, alone, id), |n| n as usize);
        let args = &f["arguments"];
        let object = args.is_object();
        let raw = if object {
            args.to_string()
        } else {
            string(args).to_owned()
        };
        s.tool(i, id, string(&f["name"]), &raw, object);
    }
    if let Some(reason) = choice["finish_reason"].as_str() {
        s.finish(reason);
    }
    s.usage(&choice["usage"]);
    s.usage(&v["usage"]);
    Ok(())
}
