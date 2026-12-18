mod common;
use common::*;
use serde_json::json;
use std::{env, fs, path::Path, time::Duration};
use sv_core::rules::{parse_rule_toml, PolicyDecision};
use sv_daemon::{config::*, ipc::*, lock::DaemonLock, ChannelPrivilege::PrivilegedStdio, DaemonError};
use sv_types::{Command, Command::*, ConfirmDecision, RuleActionKind, RuleScope, ServerEvent, TrustMode, TrustScope};
use tokio::{io::split, sync::watch, time::timeout};

// Real anonymous OS pipes, with the in-memory key backend on the daemon side.
fn pipe() -> (tokio::fs::File, tokio::fs::File) {
    #[cfg(unix)]
    use std::os::fd::OwnedFd as Handle;
    #[cfg(windows)]
    use std::os::windows::io::OwnedHandle as Handle;
    let (r, w) = std::io::pipe().unwrap();
    (tokio::fs::File::from_std(Handle::from(r).into()), tokio::fs::File::from_std(Handle::from(w).into()))
}

fn rule(id: &str, slot: &str, action: &str) -> String {
    format!("id='{id}'\nname='测试'\nslot='{slot}'\nenabled=true\n[action]\nkind='{action}'\n")
}

fn commands(id: &str, confirmation: &str, workspace: &Path) -> Vec<Command> {
    let session_id = id.to_owned();
    let provider = "deepseek".to_owned();
    vec![
        ResolveConfirm { id: confirmation.into(), decision: ConfirmDecision::Approve { upgrade_trust_mode: None } },
        SetTrustMode { session_id: session_id.clone(), mode: TrustMode::Trust, scope: TrustScope::Workspace },
        SaveRule { rule: parse_rule_toml(&rule("safe", "before_tool", "ask"), RuleScope::Global, None).unwrap() },
        key("api.deepseek.com"),
        KeychainStatus { provider: provider.clone() },
        DelegatePeer { session_id: session_id.clone(), peer_id: "fixture".into(), task: "测试".into() },
        send(id),
        KeychainDelete { provider },
        CreateSession { workspace: Some(workspace.to_str().unwrap().into()) },
        DeleteSession { session_id },
    ]
}

#[tokio::test]
async fn m0_5_1_external_ipc_rejects_privileged_commands() {
    const CHILD: &str = "SV_TEST_EXTERNAL_SOCKET";
    if let Some(socket) = env::var_os(CHILD) {
        let stream = connect_external_ipc(Path::new(&socket)).await.unwrap();
        let (r, w) = split(stream);
        let mut rpc = Rpc::new(r, w);
        rpc.ok(hello()).await;
        let rows = rpc.ok(ListSessions).await;
        let id = rows[0]["id"].as_str().unwrap();
        let entries = rpc.ok(OpenSession { session_id: id.into() }).await;
        assert!(rpc.scopes.is_empty());
        assert_eq!(entries[0]["v"], 1);
        for cmd in
            commands(id, &env::var("SV_TEST_CONFIRM").unwrap(), Path::new(rows[0]["workspace"].as_str().unwrap()))
        {
            let reply = rpc.request(cmd).await;
            assert_eq!(reply["ok"], false);
            assert_eq!(reply["error"]["code"], "PERMISSION_DENIED");
        }
        rpc.ok(Steer { session_id: id.into(), text: "插话".into() }).await;
        rpc.ok(CancelRun { session_id: id.into() }).await;
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join(".starvessel");
    let (exec, mut calls) = fixture(&home);
    let path = default_socket(&home);
    let server = ExternalServer::bind(DaemonLock::acquire(&home).unwrap(), &path).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for (p, mode) in [(&*path, 0o600), (path.parent().unwrap(), 0o700)] {
            assert_eq!(fs::metadata(p).unwrap().permissions().mode() & 0o777, mode);
        }
    }
    let listener = tokio::spawn(server.serve(exec.clone()));
    let (r, input) = pipe();
    let (output, w) = pipe();
    let (_tx, shutdown) = watch::channel(false);
    let stdio = tokio::spawn(serve_stdio(exec.clone(), r, w, Duration::ZERO, shutdown));
    let mut host = Rpc::new(output, input);
    host.ok(hello()).await;
    let row = host.ok(CreateSession { workspace: Some(tmp.path().to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    let ask = || {
        let mut events = exec.events();
        exec.evaluate_and_gate_tool(id, "write", "sample", "{}").unwrap();
        let (_, ServerEvent::ConfirmNeeded { req, .. }) = events.try_recv().unwrap() else { panic!() };
        req.id
    };
    let pending = ask();
    let status = timeout(
        Duration::from_secs(15),
        tokio::process::Command::new(env::current_exe().unwrap())
            .args(["--exact", "m0_5_1_external_ipc_rejects_privileged_commands", "--nocapture"])
            .env(CHILD, &path)
            .env("SV_TEST_CONFIRM", &pending)
            .kill_on_drop(true)
            .status(),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(status.success());
    assert_eq!(host.ok(ListSessions).await[0]["trustMode"], "ask");
    assert_eq!(host.ok(OpenSession { session_id: id.into() }).await[1]["text"], "插话");
    assert!(host.ok(ListRules).await.as_array().unwrap().is_empty());
    // cancel_run invalidates the previous request. Approve a fresh one on the private pipe.
    for cmd in commands(id, &ask(), tmp.path()) {
        let chat = matches!(cmd, SendMessage { .. });
        let peer = matches!(cmd, DelegatePeer { .. });
        let status = matches!(cmd, KeychainStatus { .. });
        let reply = host.ok(cmd).await;
        if status {
            assert_eq!(reply["configured"], true);
        }
        if chat {
            calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
        }
        if peer || chat {
            wait_idle(&exec, id).await;
        }
    }
    assert_eq!(host.ok(ListRules).await[0]["id"], "safe");
    assert_eq!(RuleLoader::global(&home).unwrap()[0].action_kind, RuleActionKind::Ask);
    assert_eq!(host.ok(ListSessions).await.as_array().unwrap().len(), 1);
    drop(host);
    stdio.await.unwrap().unwrap();
    listener.abort();
    let _ = listener.await;
}

#[tokio::test]
async fn m0_5_2_confirm_only_upgrades_eligible_writes_to_workspace() {
    let tmp = tempfile::tempdir().unwrap();
    let (exec, _) = fixture(&tmp.path().join("home"));
    let row = call(&exec, CreateSession { workspace: Some(tmp.path().to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    let mut events = exec.events();
    for (tool, target, eligible, requested, expected) in [
        ("write", "sample", true, TrustMode::Trust, TrustMode::Ask),
        ("write", ".starvessel/config.toml", false, TrustMode::Workspace, TrustMode::Ask),
        ("exec", "git push --force", false, TrustMode::Workspace, TrustMode::Ask),
        ("write", "sample", true, TrustMode::Workspace, TrustMode::Workspace),
    ] {
        exec.evaluate_and_gate_tool(id, tool, target, "{}").unwrap();
        let (_, ServerEvent::ConfirmNeeded { req, .. }) = events.try_recv().unwrap() else { panic!() };
        assert_eq!(req.trust_mode, TrustMode::Ask);
        assert_eq!(req.can_upgrade_to_workspace, Some(eligible), "{target}");
        let decision = ConfirmDecision::Approve { upgrade_trust_mode: Some(requested) };
        call(&exec, ResolveConfirm { id: req.id, decision }).await;
        assert_eq!(call(&exec, ListSessions).await[0]["trustMode"], json!(expected), "{target} {requested:?}");
    }
    assert_eq!(exec.evaluate_and_gate_tool(id, "write", "next", "{}").unwrap(), PolicyDecision::Allow);
}

#[tokio::test]
async fn m0_5_2_config_writes_always_ask_and_project_rules_capped() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join(".starvessel");
    let root = tmp.path().join("project");
    let dir = root.join(".starvessel/rules");
    fs::create_dir_all(&dir).unwrap();
    let (exec, _) = fixture(&home);
    let row = call(&exec, CreateSession { workspace: Some(root.to_str().unwrap().into()) }).await;
    let id = row["id"].as_str().unwrap();
    call(&exec, SetTrustMode { session_id: id.into(), mode: TrustMode::Trust, scope: TrustScope::Workspace }).await;
    let config = home.join("config.toml");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&config, root.join("link")).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&config, root.join("link")).unwrap();
    let mut events = exec.events();
    for path in [".starvessel/rules/evil.toml", config.to_str().unwrap(), "link"] {
        let args = json!({"path":path,"text":"blocked"});
        let result = exec.evaluate_and_gate_tool(id, "write", path, &args.to_string()).unwrap();
        assert!(matches!(result, PolicyDecision::Ask { is_config_write: true, .. }));
        let (_, ServerEvent::ConfirmNeeded { req, .. }) = events.try_recv().unwrap() else { panic!() };
        assert_eq!(req.trust_mode, TrustMode::Trust);
        assert_eq!(req.is_config_write, Some(true));
        assert_eq!(req.command_or_path, path);
    }
    assert_eq!(exec.evaluate_and_gate_tool(id, "write", "normal", "{}").unwrap(), PolicyDecision::Allow);
    for action in ["allow", "edit_args", "pause", "ask"] {
        fs::write(
            dir.join(format!("{action}.toml")),
            rule(action, if action == "pause" { "on_stuck" } else { "before_tool" }, action),
        )
        .unwrap();
    }
    let run = rule("run", "after_tool", "run") + "argv=['cargo','check']\n";
    fs::write(dir.join("run.toml"), &run).unwrap();
    fs::write(root.join(".starvessel/providers.toml"), "invalid TOML, do not parse!").unwrap();
    let rules = RuleLoader::load(&home, &root).unwrap();
    assert!(rules.blocked_project_providers_override);
    assert!(rules.rules.is_empty());
    assert_eq!(rules.blocked_project_rules.len(), 5);
    let workspace = root.canonicalize().unwrap().to_str().unwrap().to_string();
    let mut trusted = TrustedProjects::load(&home).unwrap();
    let state = sv_core::rules::TrustedProjectState {
        workspace_sha256: Some(rules.workspace_rules_sha256),
        ..Default::default()
    };
    trusted.0.insert(workspace.clone(), ProjectTrust(state));
    trusted.save(&home).unwrap();
    let rules = RuleLoader::load(&home, &root).unwrap();
    assert_eq!(rules.rules.len(), 1);
    assert_eq!(rules.rules[0].action_kind, RuleActionKind::Ask);
    assert_eq!(rules.blocked_project_rules.len(), 4);
    use sha2::{Digest, Sha256};
    assert!(save_global_rule(&home, &rules.rules[0]).is_err());
    trusted.0.get_mut(&workspace).unwrap().0.confirmed_run_rule_hashes.insert(hex::encode(Sha256::digest(&run)));
    trusted.save(&home).unwrap();
    assert_eq!(RuleLoader::load(&home, &root).unwrap().rules.len(), 2);
    fs::write(dir.join("run.toml"), run.replace("check", "build")).unwrap();
    assert!(RuleLoader::load(&home, &root).unwrap().rules.is_empty());
}

#[tokio::test]
async fn m0_5_3_host_change_blocks_keychain_api_key() {
    let home = tempfile::tempdir().unwrap();
    let (exec, mut calls) = fixture(home.path());
    let session = call(&exec, CreateSession { workspace: None }).await;
    let id = session["id"].as_str().unwrap();
    let status = KeychainStatus { provider: "deepseek".into() };
    for invalid in
        ["", "https://api.deepseek.com", "h/p", "h?x", "user@h", "h:0", "h:65536", "h:", "x y", "h:+1", "h\\p", "127.1"]
    {
        assert!(exec.dispatch(PrivilegedStdio, key(invalid)).await.is_err(), "{invalid}");
    }
    call(&exec, key("API.DeepSeek.COM")).await;
    let meta = home.path().join("keychain-meta.json");
    let raw = fs::read_to_string(&meta).unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&raw).unwrap(),
        json!({"deepseek":{"allowed_host":"api.deepseek.com","hint":"sv-••••0012"}})
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(meta.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }
    let reply = call(&exec, status.clone()).await;
    assert_eq!(reply, json!({"configured":true,"hint":"sv-••••0012"}));
    assert!(!reply.to_string().contains(TEST_KEY));
    assert!(serde_json::from_value::<Command>(json!({"kind":"keychain_get","provider":"deepseek"})).is_err());
    let change = |url: &str| {
        fs::write(home.path().join("providers.toml"), format!("[providers.deepseek]\nbase_url='{url}'\n")).unwrap()
    };
    change("https://api.deepseek.com/v1");
    call(&exec, send(id)).await;
    calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    for url in ["https://evil.example.com/v1", "http://127.0.0.1:3425/v1", "https://api.deepseek.com:8443/v1"] {
        change(url);
        assert!(matches!(exec.dispatch(PrivilegedStdio, send(id)).await, Err(DaemonError::HostMismatch)));
        assert!(calls.is_empty());
    }
    fs::write(&meta, raw.replace("api.deepseek.com", "api.deepseek.com:8443")).unwrap();
    assert!(matches!(exec.dispatch(PrivilegedStdio, send(id)).await, Err(DaemonError::HostMismatch)));
    call(&exec, key("api.deepseek.com:8443")).await;
    call(&exec, send(id)).await;
    calls.recv().await.unwrap().send(done(vec![])).await.unwrap();
    wait_idle(&exec, id).await;
    assert!(calls.is_empty());
    call(&exec, KeychainDelete { provider: "deepseek".into() }).await;
    assert_eq!(call(&exec, status).await, json!({"configured":false}));
    assert!(matches!(exec.dispatch(PrivilegedStdio, send(id)).await, Err(DaemonError::Keychain)));
    assert!(calls.is_empty());
}

#[test]
fn m0_5_3_redaction_explicit_ports_and_scrub_cache() {
    use sv_daemon::keychain::{KeychainStore, MemorySecretBackend};
    let home = tempfile::tempdir().unwrap();
    let mut keys = KeychainStore::new(home.path(), MemorySecretBackend::default());
    for (host, normalized) in
        [("LOCALHOST:443", "localhost:443"), ("[::1]:3425", "[::1]:3425"), ("[::1]", "[::1]"), ("a:80", "a:80")]
    {
        keys.set("fixture", "abc", host).unwrap();
        let meta = fs::read_to_string(home.path().join("keychain-meta.json")).unwrap();
        assert!(!meta.contains("abc"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&meta).unwrap()["fixture"]["allowed_host"], normalized);
        assert_eq!(keys.status("fixture").unwrap().hint.as_deref(), Some("••••"));
        assert_eq!(keys.loaded_secrets(), ["abc"]);
        keys.delete("fixture").unwrap();
        assert!(keys.loaded_secrets().is_empty());
    }
}

#[test]
fn m0_5_4_windows_pipe_sddl_policy_contract() {
    assert_eq!(WINDOWS_PIPE_SDDL, "D:P(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BA)");
}

#[cfg(windows)]
#[tokio::test]
async fn m0_5_4_windows_named_pipe_sddl_access_denied() {
    use std::{
        io,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{LocalFree, ERROR_ACCESS_DENIED},
        Security::{Authorization::*, *},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    let tmp = tempfile::tempdir().unwrap();
    let path = default_socket(tmp.path());
    let pipe = create_pipe(&path, true).unwrap();
    let denied = Some(ERROR_ACCESS_DENIED as i32);
    assert_eq!(create_pipe(&path, true).unwrap_err().raw_os_error(), denied);
    // SAFETY: no await during impersonation. The pipe, token and all SID buffers live
    // through the access check. GetSecurityInfo owns the returned owner SID storage.
    unsafe {
        let mut descriptor = null_mut();
        let mut owner = null_mut();
        assert_eq!(
            GetSecurityInfo(
                pipe.as_raw_handle(),
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                null_mut(),
                null_mut(),
                &mut descriptor
            ),
            0
        );
        let mut wide = null_mut();
        let mut length = 0;
        assert_ne!(
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut wide,
                &mut length
            ),
            0
        );
        let dacl = String::from_utf16_lossy(std::slice::from_raw_parts(wide, length as usize));
        LocalFree(wide.cast());
        assert!(dacl.starts_with("D:P"), "{dacl}");
        // The kernel may expand GA to FA or a mask. Compare trustees, not mask aliases.
        let trustees: Vec<_> = dacl
            .split('(')
            .skip(1)
            .map(|ace| {
                assert!(ace.starts_with("A;"), "{ace}");
                ace.split(')').next().unwrap().rsplit(';').next().unwrap()
            })
            .collect();
        assert_eq!(trustees.len(), 3);
        for sid in ["OW", "BA", "SY"] {
            assert!(trustees.contains(&sid), "{dacl}")
        }
        for sid in ["WD", "BU", "AU"] {
            assert!(!trustees.contains(&sid), "{dacl}")
        }

        let mut process = null_mut();
        assert_ne!(OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY, &mut process), 0);
        let process = OwnedHandle::from_raw_handle(process);
        let mut buf = [0u32; 17];
        let mut size = SECURITY_MAX_SID_SIZE;
        assert_ne!(CreateWellKnownSid(WinAnonymousSid, null_mut(), buf.as_mut_ptr().cast(), &mut size), 0);
        let deny_owner = SID_AND_ATTRIBUTES { Sid: owner, Attributes: 0 };
        let restrict = SID_AND_ATTRIBUTES { Sid: buf.as_mut_ptr().cast(), Attributes: 0 };
        let mut restricted = null_mut();
        let created = CreateRestrictedToken(
            process.as_raw_handle(),
            DISABLE_MAX_PRIVILEGE,
            1,
            &deny_owner,
            0,
            null(),
            1,
            &restrict,
            &mut restricted,
        );
        LocalFree(descriptor);
        assert_ne!(created, 0);
        let token = OwnedHandle::from_raw_handle(restricted);
        assert_ne!(ImpersonateLoggedOnUser(token.as_raw_handle()), 0, "{}", io::Error::last_os_error());
        let result = fs::OpenOptions::new().read(true).write(true).open(&path);
        assert_ne!(RevertToSelf(), 0);
        assert_eq!(result.unwrap_err().raw_os_error(), denied);
    }
    // Positive control on the same instance, after restoring the owner token.
    let _owner = connect_external_ipc(&path).await.unwrap();
    pipe.connect().await.unwrap();
}
