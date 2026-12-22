use asset::SharedScope;
use daemon::DaemonBridge;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::json;
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::Manager;
use tokio::{sync::mpsc, time::timeout};

// Compile the desktop modules here so the command injection point stays private.
#[path = "../src/asset.rs"]
pub mod asset;
#[path = "../src/host.rs"]
pub mod host;
pub mod daemon {
    pub(super) fn spawn_real(
        bin: &Path,
        home: &Path,
        scope: SharedScope,
        emit: impl Fn(Value) + Send + Sync + 'static,
    ) -> DaemonBridge {
        #[cfg(unix)]
        let socket = home.join("sv.sock");
        #[cfg(windows)]
        let socket = format!(
            r"\\.\pipe\sv-desktop-{}-{}",
            std::process::id(),
            home.file_name().unwrap().to_string_lossy()
        );
        let mut command = Command::new(bin);
        command
            .args(["daemon", "--stdio", "--home"])
            .arg(home)
            .arg("--external-socket")
            .arg(socket)
            .args(["--idle-secs", "0"]);
        DaemonBridge::spawn(command, scope, emit)
    }

    include!("../src/daemon.rs");
}

fn daemon_bin() -> Option<PathBuf> {
    let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../target");
    let name = if cfg!(windows) { "sv.exe" } else { "sv" };
    env::var_os("SV_DAEMON_BIN")
        .map(PathBuf::from)
        .into_iter()
        .chain(["debug", "release"].map(|profile| target.join(profile).join(name)))
        .find(|bin| bin.is_file())
}

fn asset(scope: &SharedScope, path: &Path) -> tauri::http::Response<Vec<u8>> {
    let encoded = utf8_percent_encode(path.to_str().unwrap(), NON_ALPHANUMERIC);
    asset::serve(
        &scope.read().unwrap(),
        &format!("sv-asset://localhost/{encoded}"),
    )
}

#[tokio::test]
async fn real_sv_daemon_stdio_e2e() {
    let Some(bin) = daemon_bin() else {
        assert_ne!(
            env::var("SV_REQUIRE_REAL_DAEMON").as_deref(),
            Ok("1"),
            "未找到 sv，请先运行 cargo build -p sv-daemon --bin sv"
        );
        eprintln!("跳过 real_sv_daemon_stdio_e2e，未找到 sv 二进制文件");
        return;
    };
    eprintln!("real_sv_daemon_stdio_e2e 使用 {}", bin.display());
    let home = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let preview = workspace.path().join("preview.png");
    let outside = home.path().join("outside.png");
    let link = workspace.path().join("escape.png");
    fs::write(&preview, b"preview").unwrap();
    fs::write(&outside, b"private").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&outside, &link).unwrap();

    let scope = SharedScope::default();
    let (tx, mut events) = mpsc::unbounded_channel();
    let bridge = daemon::spawn_real(&bin, home.path(), scope.clone(), move |event| {
        tx.send(event).unwrap();
    });
    let rpc = async |command| {
        timeout(Duration::from_secs(10), bridge.rpc(command))
            .await
            .expect("等待 sv 响应超时")
            .unwrap()
    };

    // The first UI request can only succeed after the bridge's automatic hello.
    assert_eq!(rpc(json!({"kind":"list_sessions"})).await, json!([]));
    let hello =
        rpc(json!({"kind":"hello","proto_version":1,"build_id":env!("CARGO_PKG_VERSION")})).await;
    assert_eq!(hello["protoVersion"], 1);
    assert_eq!(asset(&scope, &preview).status(), 403);

    let row = rpc(json!({"kind":"create_session","workspace":workspace.path()})).await;
    let id = row["id"].as_str().unwrap();
    let root = workspace.path().canonicalize().unwrap();
    assert_eq!(scope.read().unwrap().workspace(), Some(root.as_path()));
    let response = asset(&scope, &preview);
    assert_eq!(response.status(), 200);
    assert_eq!(response.body(), b"preview");
    assert_eq!(response.headers()["Content-Type"], "image/png");
    let spill = home.path().join(format!("sessions/{id}.blobs/spill.png"));
    fs::write(&spill, b"spill").unwrap();
    let response = asset(&scope, &spill);
    assert_eq!(response.status(), 200);
    assert_eq!(response.body(), b"spill");
    assert_eq!(response.headers()["Content-Type"], "image/png");
    for path in [&link, &outside] {
        assert_eq!(asset(&scope, path).status(), 403);
    }

    let entries = rpc(json!({"kind":"open_session","session_id":id})).await;
    let root = &entries[0];
    assert_eq!(root["v"], 1);
    assert_eq!(root["type"], "session_meta");
    let root_id = root["id"].as_str().unwrap();
    rpc(json!({"kind":"subscribe","session_id":id,"after_entry_id":root_id})).await;
    let notes = ["在明窗书桌上核对笔记"];
    rpc(json!({"kind":"set_notes","session_id":id,"notes":notes})).await;
    let event = timeout(Duration::from_secs(5), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event["sessionId"], id);
    assert_eq!(event["kind"], "delta");
    assert_eq!(event["delta"]["kind"], "entry_added");
    let entry = &event["delta"]["entry"];
    assert_eq!(entry["type"], "notes");
    assert_eq!(entry["items"], json!(notes));
    let note_id = entry["id"].as_str().unwrap();

    let rule = json!({
        "id":"desk-note", "name":"书桌提醒", "slot":"before_prompt", "scope":"global",
        "enabled":true, "actionKind":"add_context", "description":"检查笔记", "content":"先读笔记"
    });
    rpc(json!({"kind":"save_rule","rule":rule})).await;
    assert_eq!(rpc(json!({"kind":"list_rules"})).await, json!([rule]));
    let peers = rpc(json!({"kind":"list_peers"})).await;
    let peers = peers.as_array().unwrap();
    assert!(!peers.is_empty());
    for peer in peers {
        assert!(peer["id"].is_string() && peer["name"].is_string());
        assert!(peer["available"].is_boolean());
        assert!(matches!(peer["driver"].as_str(), Some("acp" | "codex")));
    }
    let hits = rpc(json!({"kind":"search_sessions","query":"明窗书桌"})).await;
    assert_eq!(hits[0]["sessionId"], id);
    assert_eq!(hits[0]["entryId"], note_id);
    assert_eq!(hits[0]["snippet"], notes[0]);

    rpc(json!({"kind":"set_trust_mode","session_id":id,"mode":"workspace","scope":"session"}))
        .await;
    assert_eq!(
        rpc(json!({"kind":"list_sessions"})).await[0]["trustMode"],
        "workspace"
    );
    let fork = rpc(json!({"kind":"fork_session","session_id":id,"from_entry_id":note_id})).await;
    assert_eq!(fork["parent"], note_id);
    assert!(fork["branch_label"].is_string());
    let undo = rpc(json!({"kind":"undo_turn","session_id":id,"turn_entry_id":note_id})).await;
    assert_eq!(undo, json!({"restoredFiles":[],"skippedExternal":[]}));

    let options = rpc(json!({"kind":"list_model_options"})).await;
    assert_eq!(
        options["default"],
        json!({"provider":"deepseek","model":"deepseek-flash"})
    );
    assert!(options["providers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| *p == json!({"id":"deepseek","host":"api.deepseek.com","wire":"openai_chat"})));
    let change = json!({"kind":"set_session_model","session_id":id,
        "target":{"provider":"deepseek","model":"deepseek-v4-pro"}});
    assert_eq!(
        bridge.rpc(change).await.unwrap_err(),
        "密钥未配置或无法访问钥匙串"
    );
    assert_eq!(
        rpc(json!({"kind":"list_sessions"})).await[0]["model"],
        "deepseek-flash"
    );

    let status = json!({"kind":"keychain_status","provider":"deepseek"});
    assert_eq!(rpc(status.clone()).await, json!({"configured":false}));
    let send = json!({"kind":"send_message","session_id":id,"text":"你好","attachments":[]});
    let error = timeout(Duration::from_secs(10), bridge.rpc(send))
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(error, "密钥未配置或无法访问钥匙串");
    assert_eq!(rpc(status).await, json!({"configured":false}));

    // DaemonLock clears its PID on normal exit, but not on a forced kill.
    let lock = home.path().join("run/daemon.lock");
    // Windows blocks reads while the daemon holds its exclusive file lock.
    assert!(fs::metadata(&lock).unwrap().len() > 0);
    timeout(Duration::from_secs(5), bridge.shutdown())
        .await
        .unwrap();
    assert!(fs::read(lock).unwrap().is_empty());
    assert!(scope.read().unwrap().workspace().is_none());
    assert_eq!(asset(&scope, &preview).status(), 403);
    assert_eq!(asset(&scope, &spill).status(), 403);
}

struct Cleanup(keyring::Entry);

impl Drop for Cleanup {
    fn drop(&mut self) {
        if !matches!(
            self.0.delete_credential(),
            Ok(()) | Err(keyring::Error::NoEntry)
        ) {
            if std::thread::panicking() {
                eprintln!("未能清理桌面测试的临时钥匙串条目");
            } else {
                panic!("未能清理桌面测试的临时钥匙串条目");
            }
        }
    }
}

#[test]
#[ignore = "需要真实的系统钥匙串和 sv 二进制文件"]
fn real_keychain_over_stdio_e2e() {
    let bin = daemon_bin().expect("未找到 sv 二进制文件");
    let home = tempfile::tempdir().unwrap();
    let suffix = home.path().file_name().unwrap().to_string_lossy();
    let provider = format!("sv-desktop-{}-{suffix}", std::process::id());
    let key = format!("probe-{suffix}-{}", std::process::id());
    let app = tauri::test::mock_app();
    app.manage(daemon::spawn_real(
        &bin,
        home.path(),
        SharedScope::default(),
        |_| {},
    ));
    let bridge = app.state::<DaemonBridge>();
    let _cleanup = Cleanup(keyring::Entry::new("dev.shinlab.starvessel", &provider).unwrap());
    tauri::async_runtime::block_on(async {
        host::host_keychain_set(
            bridge.clone(),
            provider.clone(),
            key.clone(),
            "example.invalid:8443".into(),
        )
        .await
        .unwrap();
        let status = host::host_keychain_status(bridge.clone(), provider.clone())
            .await
            .unwrap();
        let status = serde_json::to_value(status).unwrap();
        assert!(status["configured"] == true);
        assert!(status["hint"]
            .as_str()
            .is_some_and(|hint| hint.contains("••••")));
        assert!(!status.to_string().contains(&key));
        // Host deserialization drops unknown fields. Check the unfiltered reply too.
        let wire = bridge
            .rpc(json!({"kind":"keychain_status","provider":provider}))
            .await;
        assert!(wire == Ok(status));
        host::host_keychain_delete(bridge.clone(), provider.clone())
            .await
            .unwrap();
        let status = host::host_keychain_status(bridge.clone(), provider)
            .await
            .unwrap();
        assert!(serde_json::to_value(status).unwrap() == json!({"configured":false}));
        bridge.shutdown().await;
    });
}
