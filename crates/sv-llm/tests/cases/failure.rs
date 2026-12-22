use super::*;
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

async fn fail(status: &str, headers: &str, body: &str) -> LlmError {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut p = profile("vllm");
    p.base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    let reply = format!(
        "HTTP/1.1 {status} X\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let serve = async {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut seen = Vec::new();
        while !seen.ends_with(b"}") {
            assert_ne!(stream.read_buf(&mut seen).await.unwrap(), 0);
        }
        stream.write_all(reply.as_bytes()).await.unwrap();
        stream.shutdown().await.unwrap();
    };
    let client = LlmClient::new().unwrap();
    let request = request();
    let (result, ()) = tokio::join!(client.stream(&p, &request, None, None), serve);
    result.err().unwrap()
}

fn busy(status: u16, wait_ms: Option<u64>) -> LlmError {
    LlmError::Busy {
        status: Some(status),
        retry_after: wait_ms.map(Duration::from_millis),
    }
}

#[tokio::test]
async fn http_failures_are_sorted_by_remedy() {
    use LlmError::*;
    let cases = [
        (
            "400",
            "",
            r#"{"error":{"message":"This model's maximum context length is 131072 tokens"}}"#,
            ContextOverflow,
        ),
        (
            "400",
            "",
            r#"{"error":{"type":"invalid_request_error","message":"prompt is too long: 213462 tokens"}}"#,
            ContextOverflow,
        ),
        (
            "400",
            "",
            r#"{"message":"Range of input length should be [1, 98304]"}"#,
            ContextOverflow,
        ),
        ("413", "", "", ContextOverflow),
        (
            "400",
            "",
            r#"{"error":{"message":"private: unknown field"}}"#,
            Http(400),
        ),
        (
            "401",
            "",
            r#"{"error":{"message":"prompt is too long"}}"#,
            Http(401),
        ),
        (
            "402",
            "",
            r#"{"error":{"message":"Insufficient Balance"}}"#,
            QuotaExceeded,
        ),
        (
            "429",
            "",
            r#"{"error":{"code":"insufficient_quota"}}"#,
            QuotaExceeded,
        ),
        (
            "429",
            "",
            r#"{"error":{"code":"1308","message":"usage limit"}}"#,
            QuotaExceeded,
        ),
        (
            "429",
            "retry-after: 2\r\n",
            r#"{"error":{"message":"prompt is too long for this minute"}}"#,
            busy(429, Some(2000)),
        ),
        (
            "429",
            "retry-after-ms: 250\r\nretry-after: 9\r\n",
            "",
            busy(429, Some(250)),
        ),
        (
            "503",
            "retry-after: Wed, 21 Oct 2026 07:28:00 GMT\r\n",
            "",
            busy(503, None),
        ),
        ("529", "", "", busy(529, None)),
        ("500", "x-should-retry: false\r\n", "", Http(500)),
    ];
    for (status, headers, body, expected) in cases {
        let error = fail(status, headers, body).await;
        assert_eq!(error, expected, "{status} {body}");
        // Provider text never leaves the classifier.
        assert!(!format!("{error} {error:?}").contains("private"));
    }
}

#[tokio::test]
async fn stream_errors_are_sorted_without_a_status() {
    let failed =
        json!({"type":"response.failed","response":{"error":{"code":"context_length_exceeded"}}});
    let overloaded = json!({"type":"error","error":{"type":"overloaded_error"}});
    let unknown = json!({"type":"response.failed","response":{"error":{"message":"private"}}});
    for (name, frame, expected) in [
        ("openai", failed, LlmError::ContextOverflow),
        (
            "anthropic",
            overloaded,
            LlmError::Busy {
                status: None,
                retry_after: None,
            },
        ),
        ("openai", unknown, LlmError::Provider),
    ] {
        let error = replay(&profile(name), &sse(&[frame]), 7).await.unwrap_err();
        assert_eq!(error, expected);
    }
}

fn calls(events: Vec<LlmStreamEvent>) -> Vec<(String, Value)> {
    let Some(Done { tool_calls, .. }) = events.into_iter().last() else {
        panic!("no Done")
    };
    tool_calls.into_iter().map(|c| (c.id, c.args)).collect()
}

#[tokio::test]
async fn raw_control_characters_and_stray_backslashes_are_repaired() {
    let run = |args: &'static str| async move {
        let call = json!({"index":0,"id":"a","function":{"name":"exec","arguments":args}});
        let data = sse(&[
            json!({"choices":[{"delta":{"tool_calls":[call]},"finish_reason":"tool_calls"}]}),
        ]);
        replay(&profile("deepseek"), &data, 11).await.map(calls)
    };
    let command = |text: &str| Ok(vec![("a".to_string(), json!({"command":text}))]);
    assert_eq!(run("{\"command\":\"a\n\tb\"}").await, command("a\n\tb"));
    assert_eq!(
        run(r#"{"command":"grep '\d+\.\u12' \"x\" \\d 中文"}"#).await,
        command(r#"grep '\d+\.\u12' "x" \d 中文"#)
    );
    // Missing text is never invented.
    for broken in ["{\"command\":\"rm -rf\n", "{\"command\":", "[\"a\nb\"]"] {
        assert_eq!(run(broken).await, Err(LlmError::InvalidToolCall));
    }
}

#[tokio::test]
async fn calls_without_an_index_are_matched_by_id() {
    let delta = |calls: Value| json!({"choices":[{"delta":{"tool_calls":calls}}]});
    let call = |id: &str, args: &str| json!({"id":id,"function":{"name":"read","arguments":args}});
    let more = |args: &str| json!({"function":{"arguments":args}});
    let end = json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]});
    let (one, two) = (json!({"path":"1"}), json!({"path":"2"}));
    let expected = vec![("a".to_string(), one), ("b".to_string(), two)];
    let (a1, a2, b1, b2) = ("{\"path\":", "\"1\"}", "{\"path\":", "\"2\"}");
    for frames in [
        vec![
            delta(json!([call("a", "{\"path\":\"1\"}")])),
            delta(json!([call("b", "{\"path\":\"2\"}")])),
        ],
        vec![
            delta(json!([call("a", a1)])),
            delta(json!([more(a2)])),
            delta(json!([call("b", b1)])),
            delta(json!([more(b2)])),
        ],
        vec![
            delta(json!([call("a", a1), call("b", b1)])),
            delta(json!([more(a2), more(b2)])),
        ],
        vec![
            delta(json!([call("a", a1), call("b", b1)])),
            delta(json!([call("b", b2)])),
            delta(json!([call("a", a2)])),
        ],
    ] {
        let data = sse(&[frames, vec![end.clone()]].concat());
        assert_eq!(
            calls(replay(&profile("vllm"), &data, 13).await.unwrap()),
            expected
        );
    }
}

#[test]
fn claude_output_limit_fits_the_model_and_can_be_overridden() {
    let mut p = profile("anthropic");
    let mut r = request();
    r.max_tokens = None;
    let limit = |p: &ProviderProfile, r: &LlmRequest| {
        build_request(p, r).unwrap().body["max_tokens"].clone()
    };
    r.model = "claude-opus-5-6".into();
    assert_eq!(limit(&p, &r), 32_000);
    r.model = "claude-3-haiku-20240307".into();
    assert_eq!(limit(&p, &r), 4096);
    p.extra_body = json!({"max_tokens":64_000});
    assert_eq!(limit(&p, &r), 64_000);
}
