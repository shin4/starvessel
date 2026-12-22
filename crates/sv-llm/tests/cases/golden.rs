use super::*;

struct Golden {
    name: &'static str,
    wire: &'static str,
    raw: &'static str,
    summary: &'static str,
    payload: &'static str,
    input: u64,
    output: u64,
    cached_read: Option<u64>,
}

const GOLDENS: [Golden; 7] = [
    Golden {
        name: "deepseek",
        wire: "openai_chat:deepseek",
        raw: include_str!("../../fixtures/deepseek_reasoning_tool.sse"),
        summary: "先看说明",
        payload: "先看说明",
        input: 128,
        output: 22,
        cached_read: Some(96),
    },
    Golden {
        name: "glm",
        wire: "openai_chat:glm",
        raw: include_str!("../../fixtures/glm_zai_tool_stream.sse"),
        summary: "读取",
        payload: "读取",
        input: 33,
        output: 16,
        cached_read: Some(8),
    },
    Golden {
        name: "kimi",
        wire: "openai_chat:kimi",
        raw: include_str!("../../fixtures/kimi_thinking.sse"),
        summary: "思考完成",
        payload: "思考完成",
        input: 9,
        output: 7,
        cached_read: None,
    },
    Golden {
        name: "qwen",
        wire: "openai_chat:qwen",
        raw: include_str!("../../fixtures/qwen_length_truncation.sse"),
        summary: "查找",
        payload: "查找",
        input: 64,
        output: 10,
        cached_read: None,
    },
    Golden {
        name: "openai",
        wire: "openai_responses:openai",
        raw: include_str!("../../fixtures/openai_responses_encrypted.sse"),
        summary: "检查文档",
        payload: "Zml4dHVyZS1vcGVuYWk=",
        input: 200,
        output: 44,
        cached_read: Some(128),
    },
    Golden {
        name: "anthropic",
        wire: "anthropic_messages:anthropic",
        raw: include_str!("../../fixtures/anthropic_thinking_cached.sse"),
        summary: "先读文档",
        payload: "Zml4dHVyZS1hbnRocm9waWM=",
        input: 11,
        output: 42,
        cached_read: Some(2048),
    },
    Golden {
        name: "google",
        wire: "google_genai:google",
        raw: include_str!("../../fixtures/google_genai_thought_tool.sse"),
        summary: "检查文件",
        payload: "Zml4dHVyZS1nb29nbGU=",
        input: 50,
        output: 14,
        cached_read: Some(20),
    },
];

#[tokio::test]
async fn seven_golden_streams_are_chunk_invariant() {
    for Golden {
        name,
        wire,
        raw,
        summary,
        payload,
        input,
        output,
        cached_read,
    } in GOLDENS
    {
        let p = profile(name);
        let events = replay(&p, raw, raw.len()).await.unwrap();
        for size in [1, 17] {
            assert_eq!(replay(&p, raw, size).await.unwrap(), events, "{name}");
        }
        let mut reasoning = String::new();
        let mut text = String::new();
        let mut args = String::new();
        let mut last_usage = None;
        for event in &events[..events.len() - 1] {
            match event {
                TextDelta(s) => text.push_str(s),
                ThoughtDelta(s) => reasoning.push_str(s),
                ToolCallDelta { arguments, .. } => args.push_str(arguments),
                Usage(u) => last_usage = Some(u),
                Done { .. } => panic!("premature Done for {name}"),
            }
        }
        assert_eq!(reasoning, summary);
        assert_eq!(
            text,
            match name {
                "kimi" => "你好",
                "anthropic" => "正在读取。",
                _ => "",
            }
        );
        let Some(Done {
            finish_reason,
            assembled_thought: Some(t),
            tool_calls,
            usage: Some(u),
            truncated_tool_calls,
        }) = events.last()
        else {
            panic!("{name}")
        };
        assert_eq!(
            u,
            &TokenUsage {
                input,
                output,
                cached_read,
                cached_write: (name == "anthropic").then_some(1024)
            }
        );
        assert_eq!(Some(u), last_usage);
        assert_eq!(t.summary.as_deref(), Some(summary));
        let opaque = t.opaque.as_ref().unwrap();
        assert_eq!(opaque.wire, wire);
        assert_eq!(opaque.payload, payload);
        assert_eq!(*truncated_tool_calls, name == "qwen");
        match name {
            "qwen" => {
                assert_eq!(*finish_reason, FinishReason::Length);
                assert!(tool_calls.is_empty());
            }
            "kimi" => {
                assert_eq!(*finish_reason, FinishReason::Stop);
                assert!(tool_calls.is_empty());
            }
            _ => {
                assert_eq!(*finish_reason, FinishReason::ToolCalls);
                assert_eq!(tool_calls.len(), 1);
                assert_eq!(tool_calls[0].name, "read");
                assert_eq!(tool_calls[0].args, json!({"path":"README.md"}));
                assert_eq!(
                    serde_json::from_str::<Value>(&args).unwrap(),
                    tool_calls[0].args
                );
            }
        }
    }
}

#[tokio::test]
async fn replay_only_for_exact_provider_and_wire() {
    for Golden {
        name: source,
        raw,
        summary,
        payload,
        ..
    } in GOLDENS
    {
        let mut events = replay(&profile(source), raw, 11).await.unwrap();
        let Some(Done {
            assembled_thought: thought,
            tool_calls,
            ..
        }) = events.pop()
        else {
            panic!()
        };
        let mut req = request();
        req.messages.push(LlmMessage::Assistant {
            text: "answer".into(),
            thought,
            tool_calls,
        });
        for target in [
            "deepseek",
            "glm",
            "kimi",
            "qwen",
            "openai",
            "anthropic",
            "google",
        ] {
            let body = build_request(&profile(target), &req).unwrap().body;
            if target != source {
                assert!(!body.to_string().contains(payload), "{source} -> {target}");
                assert!(!body.to_string().contains(summary), "{source} -> {target}");
                if target == "deepseek" {
                    assert_eq!(body["messages"][3]["reasoning_content"], "");
                }
                continue;
            }
            let value = match target {
                "anthropic" => &body["messages"][1]["content"][0]["signature"],
                "google" => &body["contents"][1]["parts"][1]["thoughtSignature"],
                "openai" => &body["input"][3]["encrypted_content"],
                _ => &body["messages"][3]["reasoning_content"],
            };
            assert_eq!(value, payload, "{source}");
        }
    }
}

#[tokio::test]
async fn no_partial_calls_on_length_stop() {
    let cases = [
        ("qwen", GOLDENS[3].raw.to_owned()),
        (
            "openai",
            sse(&[
                json!({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","name":"write","call_id":"c","arguments":""}}),
                json!({"type":"response.function_call_arguments.delta","output_index":0,"delta":"{"}),
                json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}),
            ]),
        ),
        (
            "anthropic",
            sse(&[
                json!({"type":"message_start","message":{"usage":{"input_tokens":9}}}),
                json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"c","name":"write","input":{}}}),
                json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{"}}),
                json!({"type":"content_block_stop","index":0}),
                json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"}}),
                json!({"type":"message_stop"}),
            ]),
        ),
        (
            "google",
            sse(&[
                json!({"candidates":[{"content":{"parts":[{"functionCall":{"name":"write","args":{}}}]},"finishReason":"MAX_TOKENS"}]}),
            ]),
        ),
    ];
    for (name, data) in cases {
        let events = replay(&profile(name), &data, 3).await.unwrap();
        assert!(
            matches!(events.last(),Some(Done{finish_reason:FinishReason::Length,truncated_tool_calls:true,tool_calls,..}) if tool_calls.is_empty()),
            "{name}"
        );
    }
    let text = sse(&[json!({"choices":[{"finish_reason":"length","delta":{"content":"cut"}}]})]);
    assert!(matches!(
        replay(&profile("qwen"), &text, 5).await.unwrap().last(),
        Some(Done {
            finish_reason: FinishReason::Length,
            truncated_tool_calls: false,
            ..
        })
    ));
}

#[tokio::test]
async fn malformed_or_interrupted_calls_never_complete() {
    let p = profile("deepseek");
    let raw = GOLDENS[3].raw;
    assert_eq!(
        replay(&p, &raw.replace("length", "tool_calls"), 32)
            .await
            .unwrap_err(),
        LlmError::InvalidToolCall
    );
    assert_eq!(
        replay(&p, &raw[..raw.find("length").unwrap()], 32)
            .await
            .unwrap_err(),
        LlmError::UnexpectedEof
    );
    assert_eq!(
        replay(&p, "event: error\ndata: {\"message\":\"private\"}\n\n", 1)
            .await
            .unwrap_err(),
        LlmError::Provider
    );
    assert_eq!(
        replay(&p, "data: broken\n\n", 1).await.unwrap_err(),
        LlmError::Protocol
    );
    let bytes = stream::iter([Err::<Bytes, _>("private")]);
    assert_eq!(
        parse_sse(&p, bytes)
            .try_collect::<Vec<_>>()
            .await
            .unwrap_err(),
        LlmError::Transport
    );
}

#[tokio::test]
async fn tag_boundaries_parallel_calls_and_empty_args() {
    let chunks = ["前<thi", "nk>想", "法</th", "ink>后<"];
    let mut data = sse(&chunks.map(|chunk| json!({"choices":[{"delta":{"content":chunk}}]})));
    data.push_str(&sse(&[
        json!({"choices":[{"delta":{"tool_calls":[{"index":1,"id":"b","function":{"name":"find","arguments":""}},{"index":0,"id":"a","function":{"name":"read","arguments":"{"}}]}}]}),
        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]})
    ]));
    let mut p = profile("ollama");
    let events = replay(&p, &data, 2).await.unwrap();
    let text: String = events
        .iter()
        .filter_map(|e| {
            if let TextDelta(t) = e {
                Some(t.as_str())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(text, "前后<");
    assert!(
        matches!(events.last(),Some(Done{assembled_thought:Some(t),tool_calls,..}) if t.summary.as_deref()==Some("想法") && tool_calls[0].id=="a" && tool_calls[1].args==json!({}))
    );
    p.compat.allow_empty_tool_arguments = false;
    assert_eq!(
        replay(&p, &data, 20).await.unwrap_err(),
        LlmError::InvalidToolCall
    );
}

#[tokio::test]
async fn independent_signatures_survive_history_without_concatenation() {
    let cases = [
        (
            "anthropic",
            sse(&[
                json!({"type":"message_start","message":{}}),
                json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"first","signature":"opaque-one"}}),
                json!({"type":"content_block_stop","index":0}),
                json!({"type":"content_block_start","index":1,"content_block":{"type":"thinking","thinking":"second"}}),
                json!({"type":"content_block_delta","index":1,"delta":{"type":"signature_delta","signature":"opaque-two"}}),
                json!({"type":"content_block_stop","index":1}),
                json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}}),
                json!({"type":"message_stop"}),
            ]),
            [
                "/messages/1/content/0/signature",
                "/messages/1/content/1/signature",
            ],
        ),
        (
            "openai",
            sse(&[json!({"type":"response.completed","response":{"output":[
                {"type":"reasoning","summary":[{"text":"first"}],"encrypted_content":"opaque-one"},
                {"type":"reasoning","summary":[{"text":"second"}],"encrypted_content":"opaque-two"}
            ]}})]),
            ["/input/3/encrypted_content", "/input/4/encrypted_content"],
        ),
        (
            "google",
            sse(&[json!({"candidates":[{"content":{"parts":[
                {"functionCall":{"name":"read","args":{}},"thoughtSignature":"opaque-one"},
                {"functionCall":{"name":"find","args":{}},"thoughtSignature":"opaque-two"}
            ]},"finishReason":"STOP"}]})]),
            [
                "/contents/1/parts/0/thoughtSignature",
                "/contents/1/parts/1/thoughtSignature",
            ],
        ),
    ];
    for (name, data, paths) in cases {
        let p = profile(name);
        let Some(Done {
            assembled_thought: thought,
            tool_calls,
            ..
        }) = replay(&p, &data, 5).await.unwrap().pop()
        else {
            panic!("{name}")
        };
        let mut req = request();
        req.messages.push(LlmMessage::Assistant {
            text: String::new(),
            thought,
            tool_calls,
        });
        let body = build_request(&p, &req).unwrap().body;
        for (path, expected) in paths.into_iter().zip(["opaque-one", "opaque-two"]) {
            assert_eq!(
                body.pointer(path).and_then(Value::as_str),
                Some(expected),
                "{name}"
            );
        }
        let mut gateway = p.clone();
        gateway.name = "gateway".into();
        assert!(!build_request(&gateway, &req)
            .unwrap()
            .body
            .to_string()
            .contains("opaque-"));
    }
}

#[tokio::test]
async fn terminal_status_is_authoritative_and_never_reexecutes_a_snapshot() {
    let events = replay(&profile("openai"), GOLDENS[4].raw, 19)
        .await
        .unwrap();
    let deltas = events
        .iter()
        .filter(|e| matches!(e, ToolCallDelta { .. }))
        .count();
    assert_eq!(deltas, 3); // initial identity, then two actual argument chunks
    let mut data = GOLDENS[3].raw.replace(
        "data: [DONE]",
        "data: {\"choices\":[{\"finish_reason\":\"stop\"}]}",
    );
    let mut events = replay(&profile("qwen"), &data, 23).await.unwrap();
    assert!(matches!(
        events.pop(),
        Some(Done {
            finish_reason: FinishReason::Length,
            truncated_tool_calls: true,
            ..
        })
    ));
    data = sse(&[
        json!({"choices":[{"finish_reason":"content_filter","delta":{"tool_calls":[{"id":"call","function":{"name":"read","arguments":"{}"}}]}}]}),
    ]);
    assert!(
        matches!(replay(&profile("glm"),&data,5).await.unwrap().pop(),Some(Done{finish_reason:FinishReason::ContentFilter,tool_calls,..}) if tool_calls.is_empty())
    );
    let incomplete = sse(&[
        json!({"type":"message_start","message":{}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"c","name":"read","input":{"path":"file"}}}),
        json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}),
        json!({"type":"message_stop"}),
    ]);
    assert_eq!(
        replay(&profile("anthropic"), &incomplete, 10)
            .await
            .unwrap_err(),
        LlmError::UnexpectedEof
    );
}

#[tokio::test]
async fn kimi_cached_tokens_are_read_from_either_usage_location() {
    let usage = json!({"prompt_tokens":100,"completion_tokens":5,"cached_tokens":80});
    let stop = json!({"index":0,"delta":{},"finish_reason":"stop"});
    let mut in_choice = stop.clone();
    in_choice["usage"] = usage.clone();
    for frames in [
        // A null top-level usage must not hide the one inside the choice.
        vec![json!({"choices":[in_choice],"usage":null})],
        vec![
            json!({"choices":[in_choice]}),
            json!({"choices":[],"usage":usage}),
        ],
        vec![
            json!({"choices":[stop]}),
            json!({"choices":[],"usage":usage}),
        ],
    ] {
        let events = replay(&profile("kimi"), &sse(&frames), 7).await.unwrap();
        let Some(Done { usage: Some(u), .. }) = events.last() else {
            panic!("no usage")
        };
        assert_eq!((u.input, u.output, u.cached_read), (100, 5, Some(80)));
    }
}
