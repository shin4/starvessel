use super::*;
use crate::stream::provider_error;
wire!(OpenAiResponses);

pub(super) fn body(p: &ProviderProfile, r: &LlmRequest) -> Value {
    let mut input: Vec<_> = r
        .system
        .iter()
        .map(|s| json!({"role":"developer","content":s.text}))
        .collect();
    for m in &r.messages {
        match m {
            LlmMessage::User(text) => input.push(json!({"role":"user","content":text})),
            LlmMessage::ToolResult { id, output, .. } => {
                input.push(json!({"type":"function_call_output","call_id":id,"output":output}))
            }
            LlmMessage::Assistant {
                text,
                thought,
                tool_calls,
            } => {
                for (_, text, payload) in signed_blocks(p, thought, "encrypted_content") {
                    let summary = if text.is_empty() {
                        json!([])
                    } else {
                        json!([{"type":"summary_text","text":text}])
                    };
                    input.push(
                        json!({"type":"reasoning","encrypted_content":payload,"summary":summary}),
                    );
                }
                if !text.is_empty() {
                    input.push(json!({"role":"assistant","content":text}));
                }
                for t in tool_calls {
                    input.push(json!({"type":"function_call","call_id":t.id,"name":t.name,"arguments":t.args.to_string()}));
                }
            }
        }
    }
    let mut b = json!({"model":r.model,"input":input,"stream":true,"store":false,"include":["reasoning.encrypted_content"]});
    optional(&mut b, "max_output_tokens", r.max_tokens);
    optional(&mut b, "temperature", r.temperature);
    optional(&mut b, "prompt_cache_key", r.prompt_cache_key.as_ref());
    if let Some(t) = &r.thinking {
        b["reasoning"] = if t.enabled {
            json!({"effort":t.effort.as_deref().unwrap_or("medium"),"summary":"auto"})
        } else {
            json!({"effort":"none"})
        };
    }
    if !r.tools.is_empty() {
        b["tools"] = Value::Array(
            r.tools
                .iter()
                .map(|t| {
                    let mut f = json!(t);
                    f["type"] = json!("function");
                    f
                })
                .collect(),
        );
    }
    b
}

fn item(s: &mut State, i: usize, v: &Value) {
    match string(&v["type"]) {
        "function_call" => s.tool(
            i,
            string(&v["call_id"]),
            string(&v["name"]),
            string(&v["arguments"]),
            true,
        ),
        "reasoning" => {
            let summary: String = items(&v["summary"])
                .map(|part| string(&part["text"]))
                .collect();
            let previous = s
                .thoughts
                .get(&i)
                .and_then(|t| t.summary.as_deref())
                .unwrap_or_default();
            let suffix = summary.strip_prefix(previous).unwrap_or_default();
            let encrypted = string(&v["encrypted_content"]);
            if !encrypted.is_empty() {
                s.thoughts.entry(i).or_default().opaque = None;
            }
            s.thought(i, suffix, "encrypted_content", encrypted);
        }
        _ => {}
    }
}

pub(crate) fn frame(s: &mut State, v: &Value) -> Result<(), LlmError> {
    let i = index(&v["output_index"]);
    let delta = string(&v["delta"]);
    match string(&v["type"]) {
        "response.output_text.delta" | "response.refusal.delta" => s.text(delta),
        "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
            s.thought(i, delta, "encrypted_content", "")
        }
        "response.output_item.added" | "response.output_item.done" => item(s, i, &v["item"]),
        "response.function_call_arguments.delta" => s.tool(i, "", "", delta, false),
        "response.function_call_arguments.done" => {
            s.tool(i, "", string(&v["name"]), string(&v["arguments"]), true)
        }
        "response.completed" | "response.incomplete" => {
            let response = &v["response"];
            for (index, output) in items(&response["output"]).enumerate() {
                item(s, index, output);
            }
            s.usage(&response["usage"]);
            if v["type"] == "response.incomplete" || response["status"] == "incomplete" {
                s.finish(
                    response["incomplete_details"]["reason"]
                        .as_str()
                        .unwrap_or("incomplete"),
                );
            } else {
                s.finish("completed");
            }
            s.done = true;
        }
        "response.failed" | "response.cancelled" => return Err(provider_error(&v["response"])),
        _ => {}
    }
    Ok(())
}
