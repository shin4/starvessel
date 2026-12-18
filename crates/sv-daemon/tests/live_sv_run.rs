use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use sv_core::tree::parse_jsonl;
use sv_daemon::{
    ipc::hello,
    keychain::{OsKeyringBackend, SecretBackend},
};
use sv_llm::{validate_host_binding, LlmError};
use sv_types::{Command as Rpc, SessionEntryType::*};

const SV: &str = env!("CARGO_BIN_EXE_sv");
const MARKER: &str = "StarVessel-M3-Live-Token-明窗书桌-42";
const PROMPT: &str = "请务必先调用 read 工具读取当前工作区的 hello.txt，然后只用一句话回复你读到的完整内容。";

// Keep the local config precedence and token grammar in sync with sv-llm/tests/live.rs.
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
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).ok_or(LlmError::Config)?;
        let local: Self = if url.is_none() || key_file.is_none() {
            let file = fs::read_to_string(root.join("target/sv-live.toml")).map_err(|_| LlmError::Config)?;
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
            && bare.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~+/".contains(&b))
        {
            return Ok(token);
        }
    }
    Err(LlmError::Config)
}

fn endpoint(url: &str, wire: &str) -> Result<(String, String), LlmError> {
    let authority = validate_host_binding(url, None)?.authority().to_owned();
    let base = validate_host_binding(url, Some(&authority))?;
    let mut url = base.as_str().trim_end_matches('/').to_owned();
    if wire == "openai_chat" && !url.ends_with("/v1") {
        url.push_str("/v1");
    }
    Ok((url, authority))
}

#[test]
fn normalized_authority_and_wire_path() {
    for (url, wire, base, host) in [
        ("https://API.example:443/", "openai_chat", "https://api.example/v1", "api.example"),
        ("http://[::1]:8080/proxy/v1/", "openai_chat", "http://[::1]:8080/proxy/v1", "[::1]:8080"),
        ("https://api.example/proxy", "openai_chat", "https://api.example/proxy/v1", "api.example"),
        ("https://api.example/", "anthropic_messages", "https://api.example", "api.example"),
    ] {
        assert_eq!(endpoint(url, wire).unwrap(), (base.to_owned(), host.to_owned()));
    }
    for bad in ["https://user@api.example", "https://api.example?a=b", "file:///tmp"] {
        assert!(endpoint(bad, "openai_chat").is_err());
    }
}

#[test]
fn parses_only_key_tokens() {
    for input in [
        "\u{feff} 'Bearer sample+/=='",
        "// comment\nKEY=\"sample+/==\" # note",
        "some prose\napi_key = 'Bearer sample+/=='",
        "sample+/==\nignored",
    ] {
        assert!(matches!(parse_key(input), Ok("sample+/==")));
    }
    for input in ["", "# comment\nkey=''", "Bearer ", "two words", "key=bad!"] {
        assert!(parse_key(input).is_err());
    }
}

// A short-lived stdio client also works during unwinding. Wait for EOF and lock
// release before starting another sv process. Never include frames in diagnostics.
fn keychain_rpc(home: &Path, commands: &[Rpc]) -> io::Result<Vec<Value>> {
    let mut input = Vec::new();
    for (id, command) in std::iter::once(&hello()).chain(commands).enumerate() {
        writeln!(input, "{}", json!({"id":id, "command":command}))?;
    }
    let mut child = Command::new(SV)
        .args(["daemon", "--stdio", "--home"])
        .arg(home)
        .args(["--idle-secs", "0"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let sent = child.stdin.take().unwrap().write_all(&input);
    let output = child.wait_with_output()?;
    sent?;
    let invalid = || io::Error::other("sv 钥匙串请求失败");
    if !output.status.success() {
        return Err(invalid());
    }
    let mut replies = Vec::new();
    for (id, line) in String::from_utf8_lossy(&output.stdout).lines().enumerate() {
        let reply: Value = serde_json::from_str(line).map_err(|_| invalid())?;
        if reply["id"] != id || reply["ok"] != true {
            return Err(invalid());
        }
        replies.push(reply);
    }
    if replies.len() != commands.len() + 1 || replies[0]["result"]["protoVersion"] != 1 {
        return Err(invalid());
    }
    Ok(replies)
}

struct Probe<'a> {
    home: &'a Path,
    provider: String,
}

impl Drop for Probe<'_> {
    fn drop(&mut self) {
        // Prefer the same executable that created the credential (macOS ACL).
        let delete = Rpc::KeychainDelete { provider: self.provider.clone() };
        if keychain_rpc(self.home, &[delete]).is_err() && OsKeyringBackend.delete(&self.provider).is_err() {
            if std::thread::panicking() {
                eprintln!("无法清理临时钥匙串条目 {}", self.provider);
            } else {
                panic!("无法清理临时钥匙串条目 {}", self.provider);
            }
        }
    }
}

fn verify_session(home: &Path, key: &str) {
    let mut files = fs::read_dir(home.join("sessions"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"));
    let session = fs::read_to_string(files.next().expect("未生成会话")).unwrap();
    assert!(files.next().is_none());
    assert!(!session.contains(key));
    let report = parse_jsonl(&session);
    assert!(report.fatal_error.is_none() && report.corrupt_tail.is_none());
    assert!(report.skipped_lines.is_empty() && report.reparented.is_empty());
    let leaves = report.tree.leaf_ids();
    assert_eq!(leaves.len(), 1);
    let lineage = report.tree.lineage_to(leaves[0]).unwrap();
    let root = lineage[0];
    assert!(root.entry_type == SessionMeta && root.v == Some(1) && root.parent.is_none());
    let user =
        lineage.iter().position(|e| e.entry_type == User && e.text.as_deref() == Some(PROMPT)).expect("缺少用户请求");
    let (reply, turns) = lineage[user + 1..].split_last().expect("缺少最终回复");
    assert!(
        reply.entry_type == Assistant
            && reply.tool_calls.as_ref().is_none_or(Vec::is_empty)
            && reply.text.as_deref().is_some_and(|s| s.contains(MARKER)),
        "最终回复未包含文件内容"
    );
    let (index, result) = turns
        .iter()
        .enumerate()
        .find(|(_, e)| {
            e.entry_type == ToolResult
                && e.tool_name.as_deref() == Some("read")
                && e.ok == Some(true)
                && e.output.as_deref().is_some_and(|s| s.contains(MARKER))
        })
        .expect("没有成功读出文件内容的 read 结果");
    let mut calls =
        turns[..index].iter().filter(|e| e.entry_type == Assistant).flat_map(|e| e.tool_calls.iter().flatten());
    let call = calls
        .find(|call| {
            call.name == "read"
                && Some(&call.id) == result.call_id.as_ref()
                && call.args["path"].as_str().is_some_and(|p| Path::new(p).ends_with("hello.txt"))
        })
        .expect("工具结果缺少对应的 read 调用");
    let entries = lineage.len() + report.meta_entries.len();
    println!("sv run 已验证 {entries} 条 JSONL 记录，tool_call={}", call.name);
}

#[tokio::test]
#[ignore = "requires local Magpie config via env or target/sv-live.toml"]
async fn live_sv_run() -> Result<(), LlmError> {
    let LiveConfig { url, model, wire, key_file } = LiveConfig::load()?;
    let (base, allowed_host) = endpoint(&url, &wire)?;
    let contents = fs::read_to_string(key_file).map_err(|_| LlmError::Config)?;
    let key = parse_key(&contents)?;
    let model = match model.trim() {
        slug if slug.is_empty() || slug.eq_ignore_ascii_case("auto") => "opencode-go/deepseek-v4.1-flash",
        slug => slug,
    };
    if model.contains(key) || base.contains(key) {
        return Err(LlmError::Config);
    }
    let home = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    fs::write(workspace.path().join("hello.txt"), MARKER).unwrap();
    let provider = format!("sv-m3-live-probe-{}-{:016x}", std::process::id(), rand::random::<u64>());
    let compat = if wire == "openai_chat" && model.to_ascii_lowercase().contains("deepseek") {
        "thinking_format = \"deepseek\"\nrequires_reasoning_content_on_assistant_messages = true"
    } else {
        ""
    };
    let config =
        format!("[providers.{provider}]\nwire = \"{wire}\"\nbase_url = {}\n{compat}", toml::Value::String(base));
    fs::write(home.path().join("providers.toml"), config).unwrap();

    let probe = Probe { home: home.path(), provider };
    let replies = keychain_rpc(
        probe.home,
        &[
            Rpc::KeychainSet { provider: probe.provider.clone(), api_key: key.into(), allowed_host },
            Rpc::KeychainStatus { provider: probe.provider.clone() },
        ],
    )
    .unwrap();
    assert!(replies.iter().all(|frame| !frame.to_string().contains(key)));
    let status = &replies[2]["result"];
    assert!(status["configured"] == true && status["hint"].as_str().is_some_and(|s| s.contains("••••")));

    let run = tokio::process::Command::new(SV)
        .args(["run", "--home"])
        .arg(probe.home)
        .arg("--workspace")
        .arg(workspace.path())
        .args(["--provider", &probe.provider, "--model", model, "--trust-mode", "workspace", PROMPT])
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(Duration::from_secs(300), run).await.expect("sv run 超时").unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!stdout.contains(key));
    assert!(!stderr.contains(key));
    assert!(
        output.status.success(),
        "sv run 退出状态 {}，stderr: {}",
        output.status,
        stderr.trim().replace(key, "[redacted]")
    );
    assert!(stdout.contains(MARKER), "sv run 未输出文件内容");
    verify_session(probe.home, key);
    Ok(())
}
