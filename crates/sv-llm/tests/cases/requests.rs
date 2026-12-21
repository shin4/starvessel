use super::*;

#[test]
fn builtin_and_custom_profiles() {
    let config = ProvidersConfig::parse(
        r#"
[providers.local-magpie]
wire = "anthropic_messages"
base_url = "http://127.0.0.1:3425"
extra_headers = { "X-Client" = "starvessel-v2" }
"#,
    )
    .unwrap();
    for name in [
        "deepseek",
        "anthropic",
        "openai",
        "google",
        "glm",
        "kimi",
        "qwen",
        "minimax",
        "openrouter",
        "ollama",
        "vllm",
    ] {
        assert!(config.providers.contains_key(name));
    }
    let magpie = &config.providers["local-magpie"];
    let wire = wires::anthropic_messages::build_request(magpie, &request()).unwrap();
    assert_eq!(wire.url.as_str(), "http://127.0.0.1:3425/v1/messages");
    assert_eq!(wire.headers["x-client"], "starvessel-v2");
    assert_eq!(wire.headers["anthropic-version"], "2023-06-01");
    assert_eq!(magpie.connect_timeout_secs, 15);
    assert_eq!(magpie.thinking_idle_timeout_secs, 180);
    let loaded = ProvidersConfig::load("providers.toml").unwrap();
    assert_eq!(loaded.providers.len(), 11);
    assert!(ProvidersConfig::parse("[providers.glm]\nunknown_flag=true").is_err());
}

#[test]
fn http_is_local_by_default_and_lan_permission_is_per_provider() {
    let config =
        ProvidersConfig::parse("[providers.ollama]\nallow_insecure_lan_http=true").unwrap();
    let mut p = config.providers["deepseek"].clone();
    assert!(!p.allow_insecure_lan_http);
    assert!(config.providers["ollama"].allow_insecure_lan_http);
    for base in [
        "https://api.example",
        "http://LOCALHOST",
        "http://127.0.0.1:3425",
        "http://[::1]",
    ] {
        p.base_url = base.into();
        p.validate_transport().unwrap();
    }
    for base in [
        "http://api.example",
        "http://localhost.example",
        "http://192.0.2.10:3425",
    ] {
        p.base_url = base.into();
        p.allow_insecure_lan_http = true;
        assert!(matches!(
            p.validate_transport(),
            Err(LlmError::InsecureHttp)
        ));
    }
    // RFC 4193 reserved prefix, not a host on a real LAN.
    p.base_url = "http://[fc00::]:3425".into();
    p.allow_insecure_lan_http = false;
    assert!(matches!(
        p.validate_transport(),
        Err(LlmError::InsecureHttp)
    ));
    p.allow_insecure_lan_http = true;
    p.validate_transport().unwrap();
}

#[tokio::test]
async fn stream_refuses_plaintext_before_network_io() {
    let mut p = profile("deepseek");
    p.base_url = "http://api.example/v1".into();
    let client = LlmClient::new().unwrap();
    let result = client
        .stream(&p, &request(), Some("test-key"), Some("api.example"))
        .await;
    assert!(matches!(result, Err(LlmError::InsecureHttp)));
}

#[test]
fn presets_support_flat_and_nested_compat_and_overrides() {
    let cfg = ProvidersConfig::parse(
        r#"
[providers.deepseek]
wire="openai_chat"
base_url="https://api.deepseek.com/v1"
thinking_format="deepseek"
requires_reasoning_content_on_assistant_messages=true
connect_timeout_secs=7
thinking_idle_timeout_secs=99

[providers.deepseek.compat]
supports_store=true
supports_developer_role=true
supports_reasoning_effort=true
supports_usage_in_streaming=false
max_tokens_field="max_completion_tokens"
requires_tool_result_name=true
requires_assistant_after_tool_result=true
requires_thinking_as_text=true
requires_mistral_tool_ids=true
zai_tool_stream=true
supports_strict_mode=true
supports_parallel_tool_calls=true
supports_stream_options=true
supports_prompt_cache_key=true
supports_enable_thinking=true
strip_tool_choice_when_empty=false
merge_consecutive_system_messages=true
merge_consecutive_user_messages=true
drop_empty_assistant_content=true
tool_arguments_as_string=false
parse_inline_think_tags=true
allow_empty_tool_arguments=true
send_max_tokens=true
send_temperature=true
prefer_x_api_key_header=true
normalize_tool_call_ids=false
preserve_reasoning_in_history=true
"#,
    )
    .unwrap();
    let mut p = cfg.providers["deepseek"].clone();
    assert_eq!(
        (p.connect_timeout_secs, p.thinking_idle_timeout_secs),
        (7, 99)
    );
    let mut r = request();
    let id = "prefix:a/1".to_owned();
    r.messages.extend([
        LlmMessage::User("继续".into()),
        LlmMessage::Assistant {
            text: "".into(),
            thought: Some(ThoughtBlock {
                summary: Some("思考".into()),
                opaque: Some(OpaqueThought {
                    wire: wire_family_tag(&p),
                    kind: "reasoning_content".into(),
                    payload: "思考".into(),
                }),
            }),
            tool_calls: vec![ToolCallItem {
                id: id.clone(),
                name: "read".into(),
                args: json!({"path":"a"}),
            }],
        },
        LlmMessage::ToolResult {
            id,
            name: "read".into(),
            output: "example".into(),
        },
        LlmMessage::User("结束".into()),
    ]);
    let b = wires::openai_chat::build_request(&p, &r).unwrap().body;
    let m = &b["messages"];
    assert_eq!(m[0], json!({"role":"developer","content":"固定\n提示"}));
    assert_eq!(m[1]["content"], "你好\n继续");
    assert_eq!(m[2]["content"], "<think>思考</think>");
    let call = &m[2]["tool_calls"][0];
    assert_eq!(call["function"]["arguments"], json!({"path":"a"}));
    let id = call["id"].as_str().unwrap();
    assert!(id.len() == 9 && id.bytes().all(|b| b.is_ascii_alphanumeric()));
    assert_eq!(m[3]["tool_call_id"], id);
    assert_eq!(m[3]["name"], "read");
    assert_eq!(m[4]["role"], "assistant");
    assert_eq!(m[5]["role"], "user");
    assert_eq!(b["tools"][0]["function"]["strict"], true);
    assert_eq!(b["thinking"]["type"], "enabled");
    for key in ["tool_stream", "parallel_tool_calls", "enable_thinking"] {
        assert_eq!(b[key], true, "{key}");
    }
    assert_eq!(b["reasoning_effort"], "high");
    assert_eq!(b["store"], false);
    assert_eq!(b["prompt_cache_key"], "prefix");
    assert_eq!(b["max_completion_tokens"], 2048);
    assert_eq!(b["temperature"], 0.25);
    assert!(b.get("stream_options").is_none());
    assert!(
        p.compat.allow_empty_tool_arguments
            && p.compat.parse_inline_think_tags
            && p.compat.prefer_x_api_key_header
    );
    r.tools.clear();
    p.compat.preserve_reasoning_in_history = false;
    p.compat.send_max_tokens = false;
    p.compat.send_temperature = false;
    p.compat.supports_usage_in_streaming = true;
    p.compat.supports_stream_options = false;
    p.compat.requires_mistral_tool_ids = false;
    p.compat.normalize_tool_call_ids = true;
    p.compat.tool_arguments_as_string = true;
    let b = build_request(&p, &r).unwrap().body;
    assert_eq!(b["tool_choice"], "auto");
    assert_eq!(b["messages"][3]["tool_call_id"], "prefix_a_1");
    assert!(b["messages"][2]["tool_calls"][0]["function"]["arguments"].is_string());
    assert!(b["messages"][2].get("content").is_none());
    assert_eq!(b["messages"][2]["reasoning_content"], "");
    for field in [
        "temperature",
        "max_completion_tokens",
        "tools",
        "stream_options",
    ] {
        assert!(b.get(field).is_none());
    }
    p.compat.strip_tool_choice_when_empty = true;
    p.compat.supports_stream_options = true;
    let b = build_request(&p, &r).unwrap().body;
    assert!(b.get("tool_choice").is_none());
    assert_eq!(b["stream_options"]["include_usage"], true);
}

#[test]
fn all_wires_apply_nested_body_and_case_insensitive_header_overrides() {
    for (name, path) in [
        ("glm", "/api/paas/v4/chat/completions"),
        ("openai", "/v1/responses"),
        ("anthropic", "/v1/messages"),
        ("google", "/v1beta/models/sample:streamGenerateContent"),
    ] {
        let cfg = ProvidersConfig::parse(&format!(
            r#"
[providers.{name}]
extra_headers={{"X-Client"="default","X-Other"="original"}}
extra_body={{metadata={{nested={{a=1,b=2}}, list=[1,2]}}}}
"#
        ))
        .unwrap();
        let mut r = request();
        r.extra_body = json!({"metadata":{"nested":{"b":3},"list":[4]}});
        r.extra_headers.insert("x-client".into(), "specific".into());
        let req = build_request(&cfg.providers[name], &r).unwrap();
        assert_eq!(req.headers["X-Client"], "specific");
        assert_eq!(req.headers["X-Other"], "original");
        assert_eq!(req.url.path(), path);
        assert_eq!(
            req.body["metadata"],
            json!({"nested":{"a":1,"b":3},"list":[4]})
        );
        let b = req.body;
        match name {
            "glm" => assert_eq!(b["tool_stream"], true),
            "openai" => {
                assert_eq!(b["max_output_tokens"], 2048);
                assert_eq!(b["include"][0], "reasoning.encrypted_content");
                assert_eq!(b["tools"][0]["type"], "function");
            }
            "anthropic" => {
                assert_eq!(b["tools"][0]["input_schema"]["type"], "object");
                assert_eq!(b["thinking"]["budget_tokens"], 1024);
            }
            "google" => {
                assert_eq!(req.url.query(), Some("alt=sse"));
                assert_eq!(b["systemInstruction"]["parts"][0]["text"], "固定");
                assert_eq!(
                    b["generationConfig"]["thinkingConfig"]["thinkingBudget"],
                    1024
                );
                assert_eq!(b["tools"][0]["functionDeclarations"][0]["name"], "read");
            }
            _ => unreachable!(),
        }
    }
}

#[test]
fn cache_modes_honor_static_segments_ttl_and_four_breakpoint_limit() {
    let mut r = request();
    r.system = vec![r.system[0].clone(); 6];
    r.system[4].cacheable = false;
    for (mode, explicit_count) in [("auto_hybrid", 3), ("explicit", 4), ("off", 0)] {
        for ttl in ["5m", "1h"] {
            let cfg = ProvidersConfig::parse(&format!(
                "[providers.anthropic]\ncache_mode='{mode}'\ncache_ttl='{ttl}'"
            ))
            .unwrap();
            let body = build_request(&cfg.providers["anthropic"], &r).unwrap().body;
            let expected = json!({"type":"ephemeral","ttl":ttl});
            if mode == "auto_hybrid" {
                assert_eq!(body["cache_control"], expected);
            } else {
                assert!(body.get("cache_control").is_none());
            }
            let blocks = body["system"].as_array().unwrap();
            assert!(blocks[4].get("cache_control").is_none());
            let breaks: Vec<_> = blocks
                .iter()
                .filter_map(|block| block.get("cache_control"))
                .collect();
            assert_eq!(breaks, vec![&expected; explicit_count]);
            if mode != "off" {
                assert_eq!(blocks[5]["cache_control"], expected);
            } else {
                assert!(!body.to_string().contains("cache_control"));
            }
        }
    }
}

#[test]
fn binding_and_header_redaction_are_enforced_before_io() {
    let client = LlmClient::new().unwrap();
    let marker = format!("sentinel-{}", std::process::id());
    for (name, header) in [
        ("google", "x-goog-api-key"),
        ("anthropic", "x-api-key"),
        ("openai", "authorization"),
        ("deepseek", "authorization"),
        ("glm", "x-api-key"),
    ] {
        let mut p = profile(name);
        p.compat.prefer_x_api_key_header = name == "glm";
        let mut r = request();
        r.extra_headers.insert("x-custom".into(), marker.clone());
        let url = validate_host_binding(&p.base_url, None).unwrap();
        let host = Some(url.authority());
        let req = client.prepare(&p, &r, Some(&marker), host).unwrap();
        assert!(req.headers()[header].is_sensitive());
        assert!(req.headers()[header]
            .as_bytes()
            .ends_with(marker.as_bytes()));
        assert!(!format!("{req:?}").contains(&marker));
        assert!(!req.url().as_str().contains(&marker));
        for invalid in [None, Some("example.invalid")] {
            assert!(matches!(
                client.prepare(&p, &r, Some(&marker), invalid),
                Err(LlmError::HostMismatch)
            ));
        }
        r.extra_headers
            .insert("Host".into(), "example.invalid".into());
        assert!(matches!(
            client.prepare(&p, &r, Some(&marker), host),
            Err(LlmError::HostMismatch)
        ));
    }
    let err = ProvidersConfig::parse(&format!("[providers.deepseek]\nwire='{marker}'"))
        .err()
        .unwrap();
    assert!(!format!("{err:?} {err}").contains(&marker));
    for url in [
        "https://trusted.example@other.example",
        "https://user@trusted.example",
        "https://@trusted.example",
        "https://trusted.example.attacker.invalid",
        "file:///tmp",
        "https://trusted.example/?q=1",
    ] {
        assert!(validate_host_binding(url, Some("trusted.example")).is_err());
    }
}

#[test]
fn m0_5_sv_llm_host_binding_rejects_host_and_port_changes() {
    let client = LlmClient::new().unwrap();
    let mut p = profile("deepseek");
    let r = request();
    let mut prepare = |base: &str, allowed: &str| {
        p.base_url = base.into();
        client.prepare(&p, &r, Some("test-key"), Some(allowed))
    };
    for (base, allowed) in [
        ("https://api.deepseek.com:8443/v1", "api.deepseek.com"),
        ("https://api.deepseek.com/v1", "api.deepseek.com:8443"),
        ("https://api.deepseek.com.evil.com/v1", "api.deepseek.com"),
        ("http://127.0.0.1:9999/v1", "127.0.0.1"),
        ("http://127.0.0.1:3425", "127.1:3425"),
        ("http://127.0.0.1:3425", "127.0.0.1:3426"),
        ("http://192.0.2.10:3425/v1", "192.0.2.10"),
        ("http://localhost:443", "localhost"),
        ("http://localhost:0", "localhost:0"),
        ("https://local\thost", "localhost"),
        ("http://[::1]:3425", "[::1]"),
    ] {
        assert!(
            matches!(prepare(base, allowed), Err(LlmError::HostMismatch)),
            "{base} / {allowed}"
        );
    }
    for (base, allowed) in [
        ("https://api.deepseek.com/v1", "api.deepseek.com"),
        ("https://api.deepseek.com:443/v1", "api.deepseek.com"),
        ("https://trusted.example/v1", "TRUSTED.example:443"),
        ("http://localhost:80/v1", "LOCALHOST:080"),
        ("http://192.0.2.10:3425/v1", "192.0.2.10:3425"),
        ("http://[::1]:3425", "[0:0:0:0:0:0:0:1]:3425"),
    ] {
        assert!(prepare(base, allowed).is_ok(), "{base} / {allowed}");
    }
    for invalid in [
        "https://example.com",
        "example.com/",
        "example.com?q=1",
        "example.com#fragment",
        "user@example.com",
        " example.com",
        "example.\ncom",
        "example.com:",
        "example.com:+443",
        "example.com:65536",
    ] {
        assert!(matches!(
            prepare("https://example.com", invalid),
            Err(LlmError::HostMismatch)
        ));
    }
}

#[test]
fn parallel_results_preserve_call_order_and_identity_on_all_wires() {
    let mut r = request();
    let tools = ["a", "b"].map(|id| ToolCallItem {
        id: id.into(),
        name: "read".into(),
        args: json!({"path":id}),
    });
    r.messages.push(LlmMessage::Assistant {
        text: String::new(),
        thought: None,
        tool_calls: tools.to_vec(),
    });
    for t in tools {
        r.messages.push(LlmMessage::ToolResult {
            id: t.id,
            name: t.name,
            output: "done".into(),
        });
    }
    let chat = build_request(&profile("deepseek"), &r).unwrap().body;
    let responses = build_request(&profile("openai"), &r).unwrap().body;
    let google = build_request(&profile("google"), &r).unwrap().body;
    let anthropic = build_request(&profile("anthropic"), &r).unwrap().body;
    for (i, id) in ["a", "b"].iter().enumerate() {
        assert_eq!(chat["messages"][4 + i]["tool_call_id"], *id);
        assert_eq!(responses["input"][5 + i]["call_id"], *id);
        assert_eq!(responses["input"][5 + i]["type"], "function_call_output");
        assert_eq!(
            google["contents"][2]["parts"][i]["functionResponse"]["id"],
            *id
        );
        assert_eq!(anthropic["messages"][2]["content"][i]["tool_use_id"], *id);
    }
}
