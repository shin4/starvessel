use futures_util::TryStreamExt;
use reqwest::{
    header::{HeaderValue, AUTHORIZATION},
    redirect::Policy,
    Url,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};
use sv_llm::*;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct LiveConfig {
    url: String,
    model: String,
    wire: String,
    key_file: PathBuf,
}

impl LiveConfig {
    fn load() -> Result<Self, LlmError> {
        let url = env::var("SV_LIVE_MAGPIE_URL").ok();
        let key_file = env::var_os("SV_LIVE_MAGPIE_KEY_FILE").map(PathBuf::from);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(2)
            .ok_or(LlmError::Config)?;
        let local: Self = if url.is_none() || key_file.is_none() {
            let file = fs::read_to_string(root.join("target/sv-live.toml"))
                .map_err(|_| LlmError::Config)?;
            toml::from_str(&file).map_err(|_| LlmError::Config)?
        } else {
            Self::default()
        };
        let mut config = Self {
            url: url.unwrap_or(local.url),
            key_file: key_file.unwrap_or(local.key_file),
            model: env::var("SV_LIVE_MAGPIE_MODEL").unwrap_or(local.model),
            wire: env::var("SV_LIVE_MAGPIE_WIRE").unwrap_or(local.wire),
        };
        if config.url.is_empty() || config.key_file.as_os_str().is_empty() {
            return Err(LlmError::Config);
        }
        if config.wire.is_empty() {
            config.wire = "openai_chat".into();
        }
        if !matches!(config.wire.as_str(), "openai_chat" | "anthropic_messages") {
            return Err(LlmError::Config);
        }
        config.key_file = root.join(config.key_file);
        Ok(config)
    }
}

fn parse_key(contents: &str) -> Result<&str, LlmError> {
    fn unquote(s: &str) -> &str {
        s.trim_matches(|c: char| c.is_whitespace() || matches!(c, '`' | '"' | '\'' | '\u{feff}'))
    }
    for line in contents.lines().map(str::trim) {
        if line.starts_with("//") || (line.starts_with("```") && !line.ends_with("```")) {
            continue;
        }
        let mut token = unquote(line);
        let mut labeled = false;
        if let Some((name, value)) = token.split_once('=') {
            let name = unquote(name);
            if name.eq_ignore_ascii_case("api_key") || name.eq_ignore_ascii_case("key") {
                token = unquote(value);
                labeled = true;
            }
        }
        if let Some((prefix, rest)) = token.split_once(char::is_whitespace) {
            if prefix.eq_ignore_ascii_case("Bearer") {
                token = unquote(rest);
                labeled = true;
            }
        }
        // A labeled value can have a trailing note. Don't treat bare prose as a credential.
        if let Some((first, rest)) = token.split_once(char::is_whitespace) {
            if !labeled && !rest.trim_start().starts_with('#') {
                continue;
            }
            token = unquote(first);
        }
        let bare = token.trim_end_matches('=');
        if !bare.eq_ignore_ascii_case("Bearer")
            && bare.bytes().any(|b| b.is_ascii_alphanumeric())
            && bare
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~+/".contains(&b))
        {
            return Ok(token);
        }
    }
    Err(LlmError::Config)
}

fn is_deepseek(id: &str) -> bool {
    id.to_ascii_lowercase().contains("deepseek")
}

fn select_deepseek_model<'a>(ids: &[&'a str]) -> Option<&'a str> {
    ids.iter()
        .copied()
        .filter(|id| is_deepseek(id))
        .min_by_key(|id| {
            let id = id.to_ascii_lowercase();
            if id.contains("4.1") || id.contains("flash") {
                0
            } else if id.contains("chat") || id.contains("reasoner") {
                1
            } else {
                2
            }
        })
}

// A gateway can echo arbitrary strings (including credentials) in a model ID.
fn safe_slug<'a>(id: &'a str, key: &str) -> &'a str {
    if id.contains(key)
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~+/:@".contains(&b))
    {
        "[redacted]"
    } else {
        id
    }
}

async fn discover_model(base: &Url, key: &str, configured: &str) -> Result<String, LlmError> {
    let mut auth = HeaderValue::from_bytes(&[b"Bearer ".as_slice(), key.as_bytes()].concat())
        .map_err(|_| LlmError::Config)?;
    auth.set_sensitive(true);
    let response = reqwest::Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| LlmError::Transport)?
        .get(base.join("/v1/models").map_err(|_| LlmError::Config)?)
        .header(AUTHORIZATION, auth)
        .send()
        .await
        .map_err(|_| LlmError::Transport)?;
    if !response.status().is_success() {
        return Err(LlmError::Http(response.status().as_u16()));
    }
    let body: Value = response.json().await.map_err(|_| LlmError::Protocol)?;
    let ids: Vec<_> = body["data"]
        .as_array()
        .ok_or(LlmError::Protocol)?
        .iter()
        .filter_map(|entry| entry["id"].as_str().filter(|id| !id.is_empty()))
        .collect();
    let model = if configured.is_empty() || configured.eq_ignore_ascii_case("auto") {
        let candidates: Vec<_> = ids.iter().copied().filter(|id| !id.contains(key)).collect();
        select_deepseek_model(&candidates)
    } else {
        Some(configured)
    };
    let shown: Vec<_> = ids
        .iter()
        .copied()
        .filter(|id| model.is_none() || is_deepseek(id) || *id == configured)
        .map(|id| safe_slug(id, key))
        .collect();
    let label = if model.is_some() {
        "matching"
    } else {
        "available"
    };
    println!("models={} {label}={shown:?}", ids.len());
    model
        .filter(|id| !id.contains(key))
        .map(str::to_owned)
        .ok_or(LlmError::Config)
}

#[test]
fn key_file_uses_first_nonempty_line() {
    for input in [
        " \r\n  sample  \r\nignored",
        "`sample`",
        "```\n`Bearer sample`\n```",
        "bearer  `sample`",
    ] {
        assert!(matches!(parse_key(input), Ok("sample")));
    }
    for input in ["  \n", "``", "Bearer ", "Bearer ``", "two words"] {
        assert!(matches!(parse_key(input), Err(LlmError::Config)));
    }
}

#[test]
fn key_token_extraction() {
    for input in [
        "# sample file\napi_key = 'sample'\nkey=ignored",
        "some prose\nKEY=\"sample\" # comment",
        "api_key=\nBearer ''\n`api_key='Bearer sample'`",
        "\u{feff} \"bEaReR `sample`\"",
        "```text\n\nBearer 'sample' trailing note\n```",
        "//ignored\napi_key = `sample` ignored",
    ] {
        assert!(matches!(parse_key(input), Ok("sample")));
    }
    assert!(matches!(parse_key("key='sample+/=='"), Ok("sample+/==")));
    assert!(parse_key("key=''\napi_key=\n# comment").is_err());
    assert_eq!(safe_slug("deepseek-sample", "sample"), "[redacted]");
    assert_eq!(safe_slug("deepseek\nchat", "sample"), "[redacted]");
}

#[test]
fn deepseek_slug_priority() {
    let ids = [
        "other-flash",
        "DeepSeek-V3",
        "vendor/DEEPSEEK-Reasoner",
        "DeepSeek-Flash",
    ];
    assert_eq!(select_deepseek_model(&ids), Some(ids[3]));
    assert_eq!(select_deepseek_model(&ids[..3]), Some(ids[2]));
    assert_eq!(select_deepseek_model(&ids[..2]), Some(ids[1]));
    assert_eq!(select_deepseek_model(&ids[..1]), None);
    assert_eq!(
        select_deepseek_model(&[ids[1], "deepseek-chat"]),
        Some("deepseek-chat")
    );
    assert_eq!(
        select_deepseek_model(&[ids[2], "DeepSeek-V4.1"]),
        Some("DeepSeek-V4.1")
    );
}

fn verify_replay(config: &ProvidersConfig, mut follow_up: LlmRequest) -> Result<(), LlmError> {
    let local = &config.providers["local-magpie"];
    let anthropic = &config.providers["anthropic"];
    let same = build_request(local, &follow_up)?;
    let foreign = build_request(anthropic, &follow_up)?;

    // Compare against the exact same history without thought. Never dump either body on failure.
    let LlmMessage::Assistant { thought, .. } = &mut follow_up.messages[1] else {
        return Err(LlmError::Protocol);
    };
    let opaque = thought.take().and_then(|t| t.opaque);
    assert!(
        foreign.body == build_request(anthropic, &follow_up)?.body,
        "跨供应商请求携带了推理内容"
    );
    let assistant = &same.body["messages"][1];
    let needs_reasoning = local
        .compat
        .requires_reasoning_content_on_assistant_messages;
    let Some(opaque) = opaque else {
        if needs_reasoning {
            assert!(assistant["reasoning_content"] == "");
        }
        return Ok(());
    };
    match local.wire {
        ProviderWire::OpenAiChat => {
            assert!(opaque.wire == "openai_chat:local-magpie");
            let field = if opaque.kind == "reasoning" && !needs_reasoning {
                "reasoning"
            } else {
                "reasoning_content"
            };
            assert!(assistant[field] == opaque.payload, "同供应商未保留推理内容");
        }
        ProviderWire::AnthropicMessages => {
            assert!(opaque.wire == "anthropic_messages:local-magpie");
            let content = &assistant["content"];
            if opaque.kind == "signature[]" {
                let blocks: Vec<(usize, String, String)> =
                    serde_json::from_str(&opaque.payload).map_err(|_| LlmError::Protocol)?;
                for (i, (_, _, signature)) in blocks.iter().enumerate() {
                    assert!(content[i]["signature"] == *signature);
                }
            } else {
                assert!(content[0]["signature"] == opaque.payload);
            }
        }
        _ => return Err(LlmError::Config),
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires Magpie URL and key file via environment or target/sv-live.toml"]
async fn live_magpie_sse_smoke() -> Result<(), LlmError> {
    let LiveConfig {
        url: base_url,
        model,
        wire,
        key_file,
    } = LiveConfig::load()?;
    let authority = validate_host_binding(&base_url, None)?
        .authority()
        .to_owned();
    let mut base = validate_host_binding(&base_url, Some(&authority))?;
    if base.path() == "/" && wire == "openai_chat" {
        base.set_path("/v1");
    }
    let contents = fs::read_to_string(key_file).map_err(|_| LlmError::Config)?;
    let key = parse_key(&contents)?;
    let model = discover_model(&base, key, model.trim()).await?;
    let compat = if wire == "openai_chat" && is_deepseek(&model) {
        "thinking_format = \"deepseek\"\nrequires_reasoning_content_on_assistant_messages = true"
    } else {
        ""
    };
    let config = ProvidersConfig::parse(&format!(
        "[providers.local-magpie]\nwire = \"{wire}\"\nbase_url = {}\n{compat}",
        toml::Value::String(base.into())
    ))?;
    let mut request = LlmRequest {
        model,
        messages: vec![LlmMessage::User("请用一句简短中文回复：收到。".into())],
        ..Default::default()
    };
    let mut events = LlmClient::new()?
        .stream(
            &config.providers["local-magpie"],
            &request,
            Some(key),
            Some(&authority),
        )
        .await?;
    let (mut text, mut thought) = (String::new(), String::new());
    let (mut text_deltas, mut thought_deltas) = (0, 0);
    let mut last_usage = None;
    while let Some(event) = events.try_next().await? {
        match event {
            LlmStreamEvent::TextDelta(chunk) => {
                text.push_str(&chunk);
                text_deltas += 1;
            }
            LlmStreamEvent::ThoughtDelta(chunk) => {
                thought.push_str(&chunk);
                thought_deltas += 1;
            }
            LlmStreamEvent::Usage(usage) => last_usage = Some(usage),
            LlmStreamEvent::ToolCallDelta { .. } => {}
            LlmStreamEvent::Done {
                finish_reason,
                assembled_thought,
                tool_calls,
                usage,
                truncated_tool_calls,
            } => {
                assert!(events.try_next().await?.is_none());
                assert!(text_deltas > 0 && !text.trim().is_empty(), "未收到正文");
                assert!(matches!(finish_reason, FinishReason::Stop), "未正常结束");
                assert!(!truncated_tool_calls && tool_calls.is_empty());
                assert!(usage == last_usage);
                let block = assembled_thought.as_ref();
                assert!(block.and_then(|t| t.summary.as_deref()).unwrap_or_default() == thought);
                let opaque = block
                    .and_then(|t| t.opaque.as_ref())
                    .map(|o| format!("{}/{}", o.wire, o.kind))
                    .unwrap_or_else(|| "none".into());
                println!(
                    "model={} wire={wire} text_deltas={text_deltas} thought_deltas={thought_deltas} opaque={opaque} finish_reason={finish_reason:?} usage={}",
                    safe_slug(&request.model, key), serde_json::json!(usage)
                );
                request.messages.push(LlmMessage::Assistant {
                    text,
                    thought: assembled_thought,
                    tool_calls,
                });
                request
                    .messages
                    .push(LlmMessage::User("请再确认一次。".into()));
                return verify_replay(&config, request);
            }
        }
    }
    Err(LlmError::UnexpectedEof)
}
