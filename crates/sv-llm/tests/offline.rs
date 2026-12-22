use bytes::Bytes;
use futures_util::{stream, StreamExt, TryStreamExt};
use serde_json::{json, Value};
use sv_llm::{LlmStreamEvent::*, *};

mod cases {
    use super::*;
    mod failure;
    mod golden;
    mod requests;
    mod watchdog;
}

fn profile(name: &str) -> ProviderProfile {
    ProvidersConfig::default().providers.remove(name).unwrap()
}

fn request() -> LlmRequest {
    LlmRequest {
        model: "sample".into(),
        system: ["固定", "提示"]
            .map(|s| SystemSegment {
                text: s.into(),
                cacheable: true,
            })
            .into(),
        messages: vec![LlmMessage::User("你好".into())],
        tools: vec![ToolDefinition {
            name: "read".into(),
            description: "查看文件".into(),
            parameters: json!({"type":"object","properties":{}}),
        }],
        max_tokens: Some(2048),
        temperature: Some(0.25),
        thinking: Some(Thinking {
            enabled: true,
            effort: Some("high".into()),
            budget_tokens: Some(1024),
        }),
        prompt_cache_key: Some("prefix".into()),
        ..Default::default()
    }
}

async fn replay(
    p: &ProviderProfile,
    data: &str,
    size: usize,
) -> Result<Vec<LlmStreamEvent>, LlmError> {
    let bytes = stream::iter(
        data.as_bytes()
            .chunks(size)
            .map(|c| Ok::<_, ()>(Bytes::copy_from_slice(c))),
    );
    parse_sse(p, bytes).try_collect().await
}

fn sse(frames: &[Value]) -> String {
    frames.iter().map(|v| format!("data: {v}\n\n")).collect()
}
