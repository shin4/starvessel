use super::*;
wire!(GoogleGenAi);

pub(super) fn body(p: &ProviderProfile, r: &LlmRequest) -> Value {
    let mut contents = Vec::new();
    for m in &r.messages {
        match m {
            LlmMessage::User(text) => contents.push(json!({"role":"user","parts":[{"text":text}]})),
            LlmMessage::ToolResult { id, name, output } => {
                let mut response = json!({"name":name,"response":{"output":output}});
                if !id.starts_with("sv_google_") {
                    response["id"] = json!(id);
                }
                let part = json!({"functionResponse":response});
                if let Some(parts) = contents
                    .last_mut()
                    .filter(|m| m["parts"][0]["functionResponse"].is_object())
                    .and_then(|m| m["parts"].as_array_mut())
                {
                    parts.push(part);
                } else {
                    contents.push(json!({"role":"user","parts":[part]}));
                }
            }
            LlmMessage::Assistant {
                text,
                thought,
                tool_calls,
            } => {
                let mut parts = Vec::new();
                if !text.is_empty() {
                    parts.push(json!({"text":text}));
                }
                let first_call = parts.len();
                for t in tool_calls {
                    let mut call = json!({"name":t.name,"args":t.args});
                    if !t.id.starts_with("sv_google_") {
                        call["id"] = json!(t.id);
                    }
                    parts.push(json!({"functionCall":call}));
                }
                for (i, _, signature) in signed_blocks(p, thought, "thoughtSignature") {
                    if parts.is_empty() {
                        parts.push(json!({"text":""}));
                    }
                    let index = if tool_calls.is_empty() {
                        0
                    } else {
                        first_call.saturating_add(i)
                    };
                    if let Some(part) = parts.get_mut(index) {
                        part["thoughtSignature"] = json!(signature);
                    }
                }
                if !parts.is_empty() {
                    contents.push(json!({"role":"model","parts":parts}));
                }
            }
        }
    }
    let mut b = json!({"contents":contents});
    if !r.system.is_empty() {
        let parts: Vec<_> = r.system.iter().map(|s| json!({"text":s.text})).collect();
        b["systemInstruction"] = json!({"parts":parts});
    }
    if !r.tools.is_empty() {
        b["tools"] = json!([{"functionDeclarations":r.tools}]);
    }
    let mut config = json!({});
    optional(&mut config, "maxOutputTokens", r.max_tokens);
    optional(&mut config, "temperature", r.temperature);
    if let Some(t) = &r.thinking {
        let mut thinking = json!({"includeThoughts":t.enabled});
        optional(
            &mut thinking,
            "thinkingBudget",
            if t.enabled { t.budget_tokens } else { Some(0) },
        );
        config["thinkingConfig"] = thinking;
    }
    b["generationConfig"] = config;
    b
}

pub(crate) fn frame(s: &mut State, v: &Value) -> Result<(), LlmError> {
    let c = &v["candidates"][0];
    for part in items(&c["content"]["parts"]) {
        let text = string(&part["text"]);
        let summary = if part["thought"] == true {
            text
        } else {
            s.text(text);
            ""
        };
        s.thought(
            s.calls_seen,
            summary,
            "thoughtSignature",
            string(&part["thoughtSignature"]),
        );
        let call = &part["functionCall"];
        if call.is_object() {
            let i = s.calls_seen;
            s.calls_seen += 1;
            let id = format!("sv_google_{i}");
            let args = call
                .get("args")
                .map_or_else(|| "{}".into(), Value::to_string);
            s.tool(
                i,
                call["id"].as_str().unwrap_or(&id),
                string(&call["name"]),
                &args,
                true,
            );
        }
    }
    s.usage(&v["usageMetadata"]);
    if let Some(reason) = c["finishReason"].as_str() {
        s.finish(reason);
        s.done = true;
    } else if v["promptFeedback"]["blockReason"].is_string() {
        s.finish("SAFETY");
        s.done = true;
    }
    Ok(())
}
