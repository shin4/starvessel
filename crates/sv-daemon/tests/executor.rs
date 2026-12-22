mod common;
use common::*;
use serde_json::{json, Value};
use std::{fs, process::Stdio, time::Duration};
use sv_daemon::{ipc::*, lock::DaemonLock, ChannelPrivilege::*, DaemonError};
use sv_llm::LlmStreamEvent as Event;
use sv_types::{Command::*, ConfirmDecision, ServerEvent, StreamDelta, ToolCallItem, TrustMode, TrustScope};
use tokio::{
    io::{duplex, split},
    process::Command,
    sync::watch,
    time::{advance, timeout},
};

#[tokio::test(start_paused = true)]
async fn hello_and_protocol_mismatch() {
    let dir = tempfile::tempdir().unwrap();
    let (exec, _) = fixture(dir.path());
    for cmd in [hello(), Hello { proto_version: 2, build_id: "old".into() }, ListSessions] {
        let (a, b) = duplex(4096);
        let (reader, writer) = split(b);
        let (stop, rx) = watch::channel(false);
        let server = tokio::spawn(serve_stdio(exec.clone(), reader, writer, IDLE_GRACE, rx));
        let (r, w) = split(a);
        let mut rpc = Rpc::new(r, w);
        let ok = cmd == hello();
        let reply = rpc.request(cmd).await;
        if ok {
            assert_eq!(reply["result"]["protoVersion"], 1);
            write_frame(&mut rpc.writer, json!({"id":311,"command":{"kind":"keychain_get","api_key":TEST_KEY}}))
                .await
                .unwrap();
            let error = rpc.lines.next_line().await.unwrap().unwrap();
            assert!(!error.contains(TEST_KEY));
            let error: Value = serde_json::from_str(&error).unwrap();
            assert_eq!(error["id"], 311);
            assert_eq!(error["error"]["code"], "INVALID_REQUEST");
            assert_eq!(rpc.ok(ListSessions).await, json!([]));
            stop.send(true).unwrap();
        } else {
            assert_eq!(reply["error"]["code"], "PROTOCOL_MISMATCH");
            assert!(rpc.lines.next_line().await.unwrap().is_none());
        }
        server.await.unwrap().unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn external_bind_retries_when_listener_closes_after_first_probe() {
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};
    let tmp = tempfile::tempdir().unwrap();
    let lock = DaemonLock::acquire(tmp.path()).unwrap();
    let path = default_socket(tmp.path());
    let listener = UnixListener::bind(&path).unwrap();
    // Keep the old listener alive until the first connect succeeds.
    let closing = std::thread::spawn(move || drop(listener.accept().unwrap()));
    let _server = ExternalServer::bind(lock, &path).unwrap();
    closing.join().unwrap();
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
}

#[cfg(unix)]
#[tokio::test]
async fn external_bind_preserves_live_sockets_and_regular_files() {
    use std::{
        io::ErrorKind,
        os::unix::net::{UnixListener, UnixStream},
    };
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("daemon.sock");
    let bind = || ExternalServer::bind(DaemonLock::acquire(tmp.path()).unwrap(), &path);
    fs::write(&path, "keep").unwrap();
    assert!(matches!(bind(), Err(e) if e.kind() == ErrorKind::AddrInUse));
    assert_eq!(fs::read_to_string(&path).unwrap(), "keep");
    fs::remove_file(&path).unwrap();
    let _listener = UnixListener::bind(&path).unwrap();
    assert!(matches!(bind(), Err(e) if e.kind() == ErrorKind::AddrInUse));
    UnixStream::connect(&path).unwrap();
}

#[tokio::test]
async fn reopening_uses_configured_destination_without_rewriting_history() {
    let tmp = tempfile::tempdir().unwrap();
    let (exec, mut calls) = fixture(tmp.path());
    let row = call(&exec, CreateSession { workspace: None }).await;
    let id = row["id"].as_str().unwrap();
    assert_eq!(row["provider"], "deepseek");
    assert_eq!(row["model"], "deepseek-flash");
    call(&exec, key("api.deepseek.com")).await;
    call(&exec, send(id)).await;
    calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    drop(exec);

    fs::write(tmp.path().join("config.toml"), "active_provider='openai'\nactive_model='custom-id'").unwrap();
    let (exec, _) = fixture(tmp.path());
    let rows = call(&exec, ListSessions).await;
    assert_eq!(rows[0]["provider"], "openai");
    assert_eq!(rows[0]["model"], "custom-id");
    let history = call(&exec, OpenSession { session_id: id.into() }).await;
    assert_eq!(history[1]["provider"], "deepseek");
    assert_eq!(history[1]["model"], "deepseek-flash");
}

#[tokio::test]
async fn delete_session_removes_only_its_own_files_and_invalidates_index() {
    let tmp = tempfile::tempdir().unwrap();
    let (exec, _) = fixture(tmp.path());
    let create = CreateSession { workspace: None };
    let session = call(&exec, create.clone()).await;
    let other = call(&exec, create).await;
    let id = session["id"].as_str().unwrap();
    let path = std::path::Path::new(session["jsonlPath"].as_str().unwrap());
    let undo = path.with_extension("undo").join("e_12345678");
    fs::create_dir_all(&undo).unwrap();
    fs::write(undo.join("backup"), "private").unwrap();
    fs::write(path.with_extension("blobs").join("image"), "private").unwrap();
    fs::write(path.with_extension("jsonl.corrupt"), "private").unwrap();
    let keep = path.with_extension("undo.keep");
    fs::write(&keep, "other").unwrap();
    let cache = tmp.path().join("cache/index.json");
    assert!(fs::read_to_string(&cache).unwrap().contains(id));
    call(&exec, DeleteSession { session_id: id.into() }).await;
    for ext in ["jsonl", "blobs", "undo", "jsonl.corrupt"] {
        assert!(!path.with_extension(ext).exists());
    }
    assert!(!fs::read_to_string(&cache).unwrap_or_default().contains(id));
    assert_eq!(fs::read_to_string(keep).unwrap(), "other");
    let rows = call(&exec, ListSessions).await;
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["id"], other["id"]);
    assert!(!fs::read_to_string(cache).unwrap().contains(id));
}

#[cfg(unix)]
#[tokio::test]
async fn delete_session_rejects_linked_backups_and_allows_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let (exec, _) = fixture(tmp.path());
    let session = call(&exec, CreateSession { workspace: None }).await;
    let path = std::path::Path::new(session["jsonlPath"].as_str().unwrap());
    let backup = path.with_extension("undo");
    let delete = DeleteSession { session_id: session["id"].as_str().unwrap().into() };
    std::os::unix::fs::symlink(tmp.path(), &backup).unwrap();
    assert!(exec.dispatch(PrivilegedStdio, delete.clone()).await.is_err());
    assert!(path.is_file() && path.with_extension("blobs").is_dir());
    fs::remove_file(backup).unwrap();
    call(&exec, delete).await;
    assert!(!path.exists());
}

#[tokio::test]
async fn external_subscription_keeps_daemon_alive_until_last_disconnect() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let path = default_socket(home);
    #[cfg(unix)]
    {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
    }
    let (exec, _) = fixture(home);
    let server = ExternalServer::bind(DaemonLock::acquire(home).unwrap(), &path).unwrap();
    let listener = tokio::spawn(server.serve(exec.clone()));
    let (r, w) = split(connect_external_ipc(&path).await.unwrap());
    let mut client = Rpc::new(r, w);
    client.ok(hello()).await;
    let row = call(&exec, CreateSession { workspace: None }).await;
    let id = row["id"].as_str().unwrap().to_owned();
    client.ok(Subscribe { session_id: id.clone(), after_entry_id: None }).await;
    let event = client.lines.next_line().await.unwrap().unwrap();
    let frame: Value = serde_json::from_str(&event).unwrap();
    assert_eq!(frame["event"]["delta"]["entry"]["type"], "session_meta");
    call(&exec, SetNotes { session_id: id.clone(), notes: vec!["备忘".into()] }).await;
    let event = client.lines.next_line().await.unwrap().unwrap();
    let frame: Value = serde_json::from_str(&event).unwrap();
    assert_eq!(frame["event"]["delta"]["entry"]["items"][0], "备忘");
    client.ok(Unsubscribe { session_id: id.clone() }).await;
    call(&exec, SetNotes { session_id: id, notes: vec!["更新".into()] }).await;
    client.ok(ListSessions).await;
    // A paused Tokio clock can advance past the timeout before the OS delivers socket EOF.
    let grace = Duration::from_millis(100);
    let (_tx, rx) = watch::channel(false);
    let mut stdio = tokio::spawn(serve_stdio(exec, tokio::io::empty(), tokio::io::sink(), grace, rx));
    assert!(timeout(grace * 2, &mut stdio).await.is_err());
    let start = tokio::time::Instant::now();
    drop(client);
    timeout(Duration::from_secs(5), stdio).await.unwrap().unwrap().unwrap();
    assert!(start.elapsed() >= grace);
    listener.abort();
    let _ = listener.await;
}

#[tokio::test(start_paused = true)]
async fn reconnect_replays_disk_then_coalesced_deltas_then_pending_confirm() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join(".starvessel");
    let (exec, mut model) = fixture(&home);
    let row = call(&exec, CreateSession { workspace: Some(dir.path().to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    let open = OpenSession { session_id: id.into() };
    let root = call(&exec, open.clone()).await[0]["id"].as_str().unwrap().to_string();
    call(&exec, key("api.deepseek.com")).await;
    call(&exec, send(id)).await;
    let tx = model.recv().await.unwrap();
    let mut live = exec.events();
    for part in ["明窗", "书桌"] {
        tx.send(Event::TextDelta(part.into())).await.unwrap();
    }
    tokio::task::yield_now().await;
    advance(Duration::from_millis(29)).await;
    tokio::task::yield_now().await;
    assert!(live.is_empty());
    advance(Duration::from_millis(1)).await;
    tokio::task::yield_now().await;
    let (_, ServerEvent::Delta { delta: StreamDelta::TextDelta { chunk, .. }, .. }) = live.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(chunk, "明窗书桌");
    exec.evaluate_and_gate_tool(id, "write", "test", "{}").unwrap();
    let replay = Subscribe { session_id: id.into(), after_entry_id: Some(root) };
    let reply = exec.dispatch(ExternalIpc, replay.clone()).await.unwrap();
    let [ServerEvent::Delta { delta: StreamDelta::EntryAdded { entry }, .. }, ServerEvent::Delta { delta: StreamDelta::TextDelta { chunk, .. }, .. }, ServerEvent::ConfirmNeeded { req, .. }] =
        &reply.events[..]
    else {
        panic!("{:?}", reply.events)
    };
    assert_eq!(entry.text.as_deref(), Some("测试"));
    assert_eq!(chunk, "明窗书桌");
    let approve =
        ResolveConfirm { id: req.id.clone(), decision: ConfirmDecision::Approve { upgrade_trust_mode: None } };
    call(&exec, approve.clone()).await;
    assert!(matches!(exec.dispatch(PrivilegedStdio, approve).await, Err(DaemonError::NotFound)));
    // Alternating channels are never merged. Only the last 256 in-flight deltas survive.
    for i in 0..260 {
        tx.send(if i % 2 == 0 { Event::ThoughtDelta(i.to_string()) } else { Event::TextDelta(i.to_string()) })
            .await
            .unwrap();
    }
    for _ in 0..6 {
        tokio::task::yield_now().await;
    }
    advance(Duration::from_millis(30)).await;
    tokio::task::yield_now().await;
    let ring = exec.dispatch(PrivilegedStdio, replay.clone()).await.unwrap().events;
    assert_eq!(ring.len(), 257);
    assert!(matches!(&ring[1],ServerEvent::Delta{delta:StreamDelta::ThoughtDelta{chunk,..},..} if chunk=="4"));
    tx.send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    let settled = exec.dispatch(PrivilegedStdio, replay).await.unwrap().events;
    assert_eq!(settled.len(), 2);
    assert!(settled.iter().all(|e| matches!(e, ServerEvent::Delta { delta: StreamDelta::EntryAdded { .. }, .. })));
    let file = std::path::Path::new(row["jsonlPath"].as_str().unwrap());
    use std::io::Write;
    fs::OpenOptions::new().append(true).open(file).unwrap().write_all(b"{broken").unwrap();
    assert_eq!(call(&exec, open).await.as_array().unwrap().len(), 3);
    assert_eq!(fs::read(file.with_extension("jsonl.corrupt")).unwrap(), b"{broken");
}

#[tokio::test(start_paused = true)]
async fn eof_grace_waits_for_runs_and_releases_exclusive_lock() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let lock = DaemonLock::acquire(home).unwrap();
    assert!(DaemonLock::acquire(home).is_err());
    let (exec, mut model) = fixture(home);
    let row = call(&exec, CreateSession { workspace: None }).await;
    let id = row["id"].as_str().unwrap();
    call(&exec, key("api.deepseek.com")).await;
    call(&exec, send(id)).await;
    let tx = model.recv().await.unwrap();
    let (_stop, rx) = watch::channel(false);
    let runner = exec.clone();
    let server = tokio::spawn(async move {
        let _lock = lock;
        serve_stdio(runner, tokio::io::empty(), tokio::io::sink(), IDLE_GRACE, rx).await
    });
    tokio::task::yield_now().await;
    advance(Duration::from_secs(45)).await;
    assert!(!server.is_finished());
    call(&exec, CancelRun { session_id: id.into() }).await;
    tx.closed().await;
    tokio::task::yield_now().await;
    advance(Duration::from_secs(29)).await;
    tokio::task::yield_now().await;
    assert!(!server.is_finished());
    assert!(DaemonLock::acquire(home).is_err());
    advance(Duration::from_secs(1)).await;
    tokio::task::yield_now().await;
    assert!(server.is_finished());
    server.await.unwrap().unwrap();
    DaemonLock::acquire(home).unwrap();
}

#[tokio::test(start_paused = true)]
async fn edited_tool_args_recheck_policy_and_restore_exact_target() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let workspace = tmp.path().join("repo");
    fs::create_dir(&workspace).unwrap();
    let (exec, mut calls) = fixture(&home);
    let row = call(&exec, CreateSession { workspace: Some(workspace.to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    call(&exec, key("api.deepseek.com")).await;
    call(&exec, send(id)).await;
    let turn = call(&exec, OpenSession { session_id: id.into() }).await[1]["id"].as_str().unwrap().to_owned();
    let mut live = exec.events();
    calls
        .recv()
        .await
        .unwrap()
        .send(done(vec![ToolCallItem {
            id: "tc".into(),
            name: "write".into(),
            args: json!({"path":"a","text":"first"}),
        }]))
        .await
        .unwrap();
    let original = loop {
        if let (_, ServerEvent::ConfirmNeeded { req, .. }) = live.recv().await.unwrap() {
            break req;
        }
    };
    assert_eq!(original.is_config_write, Some(false));
    let replay = Subscribe { session_id: id.into(), after_entry_id: Some(turn.clone()) };
    let events = exec.dispatch(PrivilegedStdio, replay).await.unwrap().events;
    assert!(matches!(&events[..], [
        ServerEvent::Delta { delta: StreamDelta::EntryAdded { entry }, .. },
        ServerEvent::ConfirmNeeded { .. },
    ] if entry.tool_calls.is_some()));
    call(&exec, FollowUp { session_id: id.into(), text: "继续".into() }).await;
    call(&exec, SetTrustMode { session_id: id.into(), mode: TrustMode::Trust, scope: TrustScope::Session }).await;
    let edited_args_json = json!({"path":".starvessel/test","text":"edited"}).to_string();
    call(
        &exec,
        ResolveConfirm { id: original.id.clone(), decision: ConfirmDecision::EditAndApprove { edited_args_json } },
    )
    .await;
    let (_, ServerEvent::ConfirmNeeded { req, .. }) = live.recv().await.unwrap() else { panic!() };
    assert_ne!(req.id, original.id);
    assert_eq!(req.is_config_write, Some(true));
    let path = workspace.join(".starvessel/test");
    assert!(!path.exists());
    call(&exec, ResolveConfirm { id: req.id, decision: ConfirmDecision::Approve { upgrade_trust_mode: None } }).await;
    let tx = timeout(Duration::from_secs(5), calls.recv()).await.unwrap().unwrap();
    tx.send(done(vec![])).await.unwrap();
    calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    let entries = call(&exec, OpenSession { session_id: id.into() }).await;
    assert_eq!(entries[3]["type"], "tool_result");
    assert_eq!(entries[3]["ok"], true);
    assert_eq!(entries[4]["type"], "assistant");
    assert_eq!(entries[5]["type"], "follow_up");
    assert_eq!(entries[5]["text"], "继续");
    assert_eq!(fs::read_to_string(&path).unwrap(), "edited");
    assert!(!workspace.join("a").exists());
    let report = call(&exec, UndoTurn { session_id: id.into(), turn_entry_id: turn }).await;
    assert_eq!(report["restoredFiles"][0], ".starvessel/test");
    assert!(!path.exists());
}

#[tokio::test]
async fn fork_search_and_trust_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let (exec, _) = fixture(&home);
    let row = call(&exec, CreateSession { workspace: Some(dir.path().to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    let open = OpenSession { session_id: id.into() };
    let root = call(&exec, open.clone()).await[0]["id"].as_str().unwrap().to_string();
    call(&exec, SetTrustMode { session_id: id.into(), mode: TrustMode::Workspace, scope: TrustScope::Workspace }).await;
    call(&exec, SetTrustMode { session_id: id.into(), mode: TrustMode::Trust, scope: TrustScope::Session }).await;
    call(&exec, SetNotes { session_id: id.into(), notes: vec!["审查部署".into()] }).await;
    let hits = call(&exec, SearchSessions { query: "部署".into() }).await;
    assert_eq!(hits[0]["sessionId"], id);
    let fork = call(&exec, ForkSession { session_id: id.into(), from_entry_id: root.clone() }).await;
    assert_eq!(fork["parent"], root);
    assert_eq!(call(&exec, ListSessions).await[0]["trustMode"], "trust");
    drop(exec);
    let (exec, _) = fixture(&home);
    assert_eq!(call(&exec, ListSessions).await[0]["trustMode"], "workspace");
    assert_eq!(call(&exec, open).await[1], fork);
    assert!(exec.dispatch(ExternalIpc, OpenSession { session_id: "../escape".into() }).await.is_err());
}

#[tokio::test]
async fn real_sv_stdio_scope_and_external_cli() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    fs::create_dir(&home).unwrap();
    let path = default_socket(&home);
    let mut child = Command::new(env!("CARGO_BIN_EXE_sv"))
        .args(["daemon", "--stdio", "--home"])
        .arg(&home)
        .arg("--external-socket")
        .arg(&path)
        .args(["--idle-secs", "0"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut rpc = Rpc::new(child.stdout.take().unwrap(), child.stdin.take().unwrap());
    timeout(Duration::from_secs(10), async {
        assert_eq!(rpc.ok(hello()).await["protoVersion"], 1);
        let row = rpc.ok(CreateSession { workspace: Some(tmp.path().to_str().unwrap().into()) }).await;
        let id = row["id"].as_str().unwrap();
        assert_eq!(rpc.scopes.len(), 1);
        assert_eq!(rpc.scopes[0]["workspace"], json!(tmp.path().canonicalize().unwrap()));
        let blobs = home.join(format!("sessions/{id}.blobs"));
        assert_eq!(rpc.scopes[0]["blobsDir"], json!(blobs.canonicalize().unwrap()));
        let open = OpenSession { session_id: id.into() };
        let entries = rpc.ok(open.clone()).await;
        assert_eq!(entries[0]["type"], "session_meta");
        assert_eq!(entries[0]["v"], 1);
        assert_eq!(rpc.scopes[0], rpc.scopes[1]);
        for args in [vec!["inspect"], vec!["steer", id, "插话"], vec!["cancel", id]] {
            let result =
                Command::new(env!("CARGO_BIN_EXE_sv")).args(&args).arg("--socket").arg(&path).output().await.unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
            if args[0] == "inspect" {
                assert_eq!(serde_json::from_slice::<Value>(&result.stdout).unwrap()[0]["id"], id);
            }
        }
        assert_eq!(rpc.ok(open).await[1]["text"], "插话");
        drop(rpc.writer);
        assert!(child.wait().await.unwrap().success());
        DaemonLock::acquire(&home).unwrap();
        #[cfg(unix)]
        assert!(!path.exists());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn undo_reports_external_exec_and_peer_writes_without_reverting_them() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = tmp.path().join("repo");
    fs::create_dir(&workspace).unwrap();
    let (exec, mut model) = fixture(&tmp.path().join("home"));
    let row = call(&exec, CreateSession { workspace: Some(workspace.to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    call(&exec, key("api.deepseek.com")).await;
    call(&exec, SetTrustMode { session_id: id.into(), mode: TrustMode::Trust, scope: TrustScope::Session }).await;
    for (file, source) in [("external.txt", "external_exec"), ("peer.txt", "external_peer")] {
        if source == "external_exec" {
            call(&exec, send(id)).await;
            let tx = model.recv().await.unwrap();
            tx.send(done(vec![ToolCallItem {
                id: "tc".into(),
                name: "exec".into(),
                args: json!({"command":"echo external > external.txt"}),
            }]))
            .await
            .unwrap();
            model.recv().await.unwrap().send(done(vec![])).await.unwrap();
        } else {
            call(&exec, DelegatePeer { session_id: id.into(), peer_id: "fixture".into(), task: "写文件".into() }).await;
        }
        wait_idle(&exec, id).await;
        let entries = call(&exec, OpenSession { session_id: id.into() }).await;
        let entries = entries.as_array().unwrap();
        let record = &entries[entries.len() - if source == "external_exec" { 2 } else { 1 }];
        assert_eq!(record["changes"][0]["source"], source, "{entries:?}");
        let turn = entries.iter().rfind(|e| e["type"] == "user").unwrap()["id"].as_str().unwrap();
        let report = call(&exec, UndoTurn { session_id: id.into(), turn_entry_id: turn.into() }).await;
        assert_eq!(report, json!({"restoredFiles":[],"skippedExternal":[file]}));
        assert!(workspace.join(file).is_file());
    }
}

#[tokio::test]
async fn session_model_survives_restart_and_can_be_reset_or_deleted() {
    let tmp = tempfile::tempdir().unwrap();
    let (exec, _) = fixture(tmp.path());
    let row = call(&exec, CreateSession { workspace: None }).await;
    let id = row["id"].as_str().unwrap();
    let path = std::path::Path::new(row["jsonlPath"].as_str().unwrap()).with_extension("model.json");
    let target = sv_types::ModelTarget { provider: "openai".into(), model: "gpt-6.3-astra".into() };
    let change = SetSessionModel { session_id: id.into(), target: Some(target.clone()) };
    assert!(matches!(exec.dispatch(PrivilegedStdio, change.clone()).await, Err(DaemonError::Keychain)));
    assert!(!path.exists());
    let set_key =
        KeychainSet { provider: "openai".into(), api_key: TEST_KEY.into(), allowed_host: "api.openai.com".into() };
    call(&exec, set_key.clone()).await;
    call(&exec, change.clone()).await;
    assert_eq!(serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(), json!(target));
    drop(exec);
    let (exec, mut calls) = fixture(tmp.path());
    call(&exec, set_key).await;
    let rows = call(&exec, ListSessions).await;
    assert_eq!(rows[0]["provider"], "openai");
    assert_eq!(rows[0]["model"], target.model);
    call(&exec, send(id)).await;
    calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    call(&exec, key("api.deepseek.com")).await;
    fs::write(&path, b"{").unwrap();
    assert!(exec.dispatch(PrivilegedStdio, send(id)).await.is_err());
    assert_eq!(call(&exec, ListSessions).await[0]["model"], "");
    call(&exec, SetSessionModel { session_id: id.into(), target: None }).await;
    assert!(!path.exists());
    assert_eq!(call(&exec, ListSessions).await[0]["model"], "deepseek-flash");
    assert_eq!(call(&exec, OpenSession { session_id: id.into() }).await[1]["provider"], "openai");
    call(&exec, change).await;
    call(&exec, DeleteSession { session_id: id.into() }).await;
    assert!(!path.exists());
}
