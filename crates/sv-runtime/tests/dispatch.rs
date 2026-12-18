use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, Instant};
use sv_runtime::{
    dispatch_tool,
    path_facts::resolve_path_facts,
    storage::{SessionStore, BLOB_SPILL_THRESHOLD},
    undo::{UndoManager, LARGE_FILE_NOTICE, MAX_UNDO_FILE_BYTES},
    Result, RuntimeError, ToolDispatchRequest, ToolExecution,
};
use sv_types::{FileChangeSource, ToolCallItem};
use tokio::sync::watch;

fn call(name: &str, args: Value) -> ToolCallItem {
    ToolCallItem {
        id: "call".into(),
        name: name.into(),
        args,
    }
}

struct Workspace {
    root: tempfile::TempDir,
    store: SessionStore,
}

impl Workspace {
    fn new() -> Result<Self> {
        let root = tempfile::tempdir()?;
        let store = SessionStore::new(root.path().join(".starvessel"));
        Ok(Self { root, store })
    }

    fn request<'a>(&'a self, call: &'a ToolCallItem) -> ToolDispatchRequest<'a> {
        ToolDispatchRequest {
            workspace_root: self.root.path(),
            store: &self.store,
            session_id: "s",
            turn_id: "t",
            call,
            approved: None,
            byok_secrets: vec![],
            scrub_wildcard_secrets: false,
            shell_override: None,
            exec_timeout: None,
        }
    }

    async fn file(&self, name: &str, args: Value) -> Result<ToolExecution> {
        dispatch_tool(self.request(&call(name, args)), None, |_| panic!()).await
    }

    fn blob(&self, out: &ToolExecution) -> Result<String> {
        let path = self
            .store
            .sessions_dir()
            .join(format!("s.{}", out.blob.as_ref().unwrap()));
        Ok(fs::read_to_string(path)?)
    }
}

#[test]
fn file_tools_cancel_before_dispatch_and_while_queued_without_disk_changes() -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(1)
        .build()?;
    let ws = Workspace::new()?;
    let root = ws.root.path();
    fs::write(root.join("existing"), "original")?;
    runtime.block_on(async {
        for item in [
            call("write", json!({"path":"new","text":"created"})),
            call("edit", json!({"path":"existing","old":"original","new":"changed"})),
            call("read", json!({"path":"existing"})),
            call("grep", json!({"pattern":"original"})),
            call("find", json!({"glob":"*"})),
        ] {
            let (release, wait) = std::sync::mpsc::channel::<()>();
            let busy = tokio::task::spawn_blocking(move || {
                let _ = wait.recv();
            });
            let (tx, rx) = watch::channel(false);
            let queued = dispatch_tool(ws.request(&item), Some(rx), |_| panic!());
            tokio::pin!(queued);
            tokio::select! {
                biased;
                result = &mut queued => panic!("{} ran inline: {result:?}", item.name),
                _ = tokio::task::yield_now() => {}
            }
            tx.send(true).unwrap();

            // A second, pre-cancelled call must finish even with the pool still blocked.
            let early = tokio::select! {
                biased;
                result = dispatch_tool(ws.request(&item), Some(tx.subscribe()), |_| panic!()) => result?,
                _ = tokio::task::yield_now() => panic!("{} queued despite cancellation", item.name),
            };
            drop(release);
            busy.await.unwrap();
            for out in [early, queued.await?] {
                assert!(!out.ok, "{}", item.name);
                assert_eq!(out.summary, "操作已取消");
                assert!(out.output.is_empty() && out.blob.is_none());
                assert!(out.file_change.is_none() && out.notice.is_none());
            }
            assert!(!root.join("new").exists());
            assert_eq!(fs::read_to_string(root.join("existing"))?, "original");
            assert!(!root.join(".starvessel").exists());
        }
        Ok(())
    })
}

#[test]
fn file_dispatch_yields_while_the_blocking_pool_is_busy() -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(1)
        .build()?;
    let ws = Workspace::new()?;
    let (release, wait) = std::sync::mpsc::channel::<()>();
    let busy = runtime.spawn_blocking(move || {
        let _ = wait.recv();
    });
    runtime.block_on(async move {
        let write = ws.file("write", json!({"path":"queued","text":"ready"}));
        tokio::pin!(write);
        tokio::select! {
            biased;
            result = &mut write => panic!("write ran inline: {result:?}"),
            _ = tokio::task::yield_now() => {}
        }
        assert!(!ws.root.path().join("queued").exists());
        drop(release);
        busy.await.unwrap();
        assert!(write.await?.ok);
        assert_eq!(fs::read_to_string(ws.root.path().join("queued"))?, "ready");
        Ok(())
    })
}

#[tokio::test]
async fn file_tools_report_diffs_and_undo_the_entire_turn() -> Result<()> {
    let ws = Workspace::new()?;
    let root = ws.root.path();
    fs::write(root.join("说明.md"), "原文\n")?;
    let write = ws
        .file(
            "write",
            json!({"path":"./说明.md","content":"草稿\n标题\n"}),
        )
        .await?;
    assert!(write.ok && write.notice.is_none() && write.blob.is_none());
    assert!(write.summary.contains("说明.md"));
    let change = write.file_change.unwrap();
    assert_eq!(change.path, "说明.md");
    assert_eq!((change.added, change.removed), (2, 1));
    assert_eq!(change.source, FileChangeSource::StarVessel);
    assert_eq!(change.reverted, None);
    assert!(change.diff_preview.unwrap().contains("-原文\n+草稿\n+标题"));
    let edit = ws
        .file(
            "edit",
            json!({"path":"说明.md","old_text":"草稿","new_text":"发布"}),
        )
        .await?;
    let change = edit.file_change.unwrap();
    assert!(edit.ok && change.reverted.is_none());
    assert_eq!((change.added, change.removed), (1, 1));
    assert_eq!(change.source, FileChangeSource::StarVessel);
    assert!(change.diff_preview.unwrap().contains("-草稿\n+发布"));
    let read = ws.file("read", json!({"path":"说明.md"})).await?;
    assert!(read.ok && read.file_change.is_none());
    assert_eq!(read.output, "发布\n标题\n");
    let grep = ws.file("grep", json!({"pattern":"^发布"})).await?;
    assert_eq!(grep.output, "说明.md:1:发布\n");
    let find = ws.file("find", json!({"glob":"*.md"})).await?;
    assert_eq!(find.output, "说明.md\n");
    ws.file("write", json!({"path":"sub/new","text":"new"}))
        .await?;
    ws.file("edit", json!({"path":"sub/new","old":"new","new":""}))
        .await?;
    assert_eq!(fs::read_to_string(root.join("sub/new"))?, "");
    let restored = UndoManager::new(ws.store.sessions_dir()).restore_turn("s", "t", root, false)?;
    assert_eq!(restored.restored_files, ["说明.md", "sub/new"]);
    assert_eq!(fs::read_to_string(root.join("说明.md"))?, "原文\n");
    assert!(!root.join("sub/new").exists());
    Ok(())
}

#[tokio::test]
async fn rejects_ambiguous_missing_or_malformed_arguments() -> Result<()> {
    let ws = Workspace::new()?;
    for (name, args) in [
        ("unknown", json!({})),
        ("read", json!(["file"])),
        ("read", json!({"path":" "})),
        ("write", json!({"path":"file","text":"a","content":"b"})),
        ("write", json!({"path":"file","content":true})),
        ("edit", json!({"path":"file","old":"a"})),
        ("find", json!({"glob":"*", "path":null})),
        ("grep", json!({"pattern":42})),
        ("exec", json!({"command":"\t"})),
        ("exec", json!({"command":"echo","cwd":".."})),
    ] {
        assert!(
            matches!(ws.file(name, args).await, Err(RuntimeError::Invalid(_))),
            "{name}"
        );
    }
    assert!(!ws.root.path().join("file").exists());
    Ok(())
}

#[tokio::test]
async fn confirms_only_the_exact_config_target_and_rejects_symlink_escapes() -> Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::symlink as link;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_dir as link;
    let ws = Workspace::new()?;
    let root = ws.root.path();
    let home = root.join(".starvessel");
    let outside = tempfile::tempdir()?;
    fs::write(outside.path().join("secret"), "private")?;
    link(outside.path(), root.join("escape"))?;
    for (name, args) in [
        ("read", json!({"path":"escape/secret"})),
        ("write", json!({"path":"escape/new","text":"bad"})),
        (
            "edit",
            json!({"path":"escape/secret","old":"private","new":"bad"}),
        ),
        ("grep", json!({"path":"escape","pattern":"private"})),
        ("find", json!({"path":"escape","glob":"*"})),
    ] {
        assert!(
            matches!(
                ws.file(name, args).await,
                Err(RuntimeError::OutsideWorkspace)
            ),
            "{name}"
        );
    }
    assert_eq!(
        fs::read_to_string(outside.path().join("secret"))?,
        "private"
    );
    assert!(!outside.path().join("new").exists());

    fs::create_dir_all(&home)?;
    link(&home, root.join("config"))?;
    let path = "config/rules.toml";
    let write = call("write", json!({"path":path,"text":"ok"}));
    let mut req = ws.request(&write);
    assert!(matches!(
        dispatch_tool(ws.request(&write), None, |_| {}).await,
        Err(RuntimeError::ConfirmationRequired(_))
    ));
    req.approved = Some(resolve_path_facts("config/other", Some(root), &home)?);
    assert!(matches!(
        dispatch_tool(req, None, |_| {}).await,
        Err(RuntimeError::OutsideWorkspace)
    ));
    assert!(!home.join("rules.toml").exists());
    let mut req = ws.request(&write);
    req.approved = Some(resolve_path_facts(path, Some(root), &home)?);
    let out = dispatch_tool(req, None, |_| {}).await?;
    assert_eq!(out.file_change.unwrap().path, ".starvessel/rules.toml");
    assert!(matches!(
        ws.file("edit", json!({"path":path,"old":"ok","new":"bad"}))
            .await,
        Err(RuntimeError::ConfirmationRequired(_))
    ));
    assert_eq!(fs::read_to_string(home.join("rules.toml"))?, "ok");
    Ok(())
}

#[tokio::test]
async fn large_file_requires_confirmation_and_reports_skipped_backup() -> Result<()> {
    let ws = Workspace::new()?;
    let root = ws.root.path();
    fs::File::create(root.join("large"))?.set_len(MAX_UNDO_FILE_BYTES + 1)?;
    let write = call("write", json!({"path":"large","text":"after"}));
    assert!(matches!(
        dispatch_tool(ws.request(&write), None, |_| {}).await,
        Err(RuntimeError::ConfirmationRequired(LARGE_FILE_NOTICE))
    ));
    let mut req = ws.request(&write);
    req.approved = Some(resolve_path_facts(
        "large",
        Some(root),
        &root.join(".starvessel"),
    )?);
    let out = dispatch_tool(req, None, |_| {}).await?;
    assert_eq!(out.notice, Some(LARGE_FILE_NOTICE));
    let change = out.file_change.as_ref().unwrap();
    let preview = change.diff_preview.as_ref().unwrap();
    assert!(preview.len() <= BLOB_SPILL_THRESHOLD);
    let full = ws.blob(&out)?;
    assert!(full.starts_with(preview) && full.len() > BLOB_SPILL_THRESHOLD);
    let restored = UndoManager::new(ws.store.sessions_dir()).restore_turn("s", "t", root, false)?;
    assert_eq!(restored.skipped_large_files, ["large"]);
    assert_eq!(fs::read_to_string(root.join("large"))?, "after");
    Ok(())
}

#[tokio::test]
async fn exec_scrubs_loaded_keys_and_optional_wildcards() -> Result<()> {
    use std::env;
    if env::var_os("SV_EXEC_TEST_URL").is_none() {
        let status = tokio::process::Command::new(env::current_exe()?)
            .args([
                "--exact",
                "exec_scrubs_loaded_keys_and_optional_wildcards",
                "--nocapture",
            ])
            .env("SV_EXEC_TEST_URL", "prefix:fake-exec-key:suffix")
            .env("STARVESSEL_EXEC_TEST", "internal")
            .env("SV_EXEC_TEST_TOKEN", "keep")
            .status()
            .await?;
        assert!(status.success());
        return Ok(());
    }
    let ws = Workspace::new()?;
    #[cfg(unix)]
    let (shell, script) = (
        "/bin/sh",
        r#"echo "$SV_EXEC_TEST_URL/$STARVESSEL_EXEC_TEST/$SV_EXEC_TEST_TOKEN""#,
    );
    #[cfg(windows)]
    let (shell, script) = (
        "powershell.exe",
        r#"echo "$env:SV_EXEC_TEST_URL/$env:STARVESSEL_EXEC_TEST/$env:SV_EXEC_TEST_TOKEN""#,
    );
    let exec = call("exec", json!({"command":script}));
    for wildcard in [false, true] {
        let mut req = ws.request(&exec);
        req.shell_override = Some(shell.into());
        req.byok_secrets.push("fake-exec-key".into());
        req.scrub_wildcard_secrets = wildcard;
        let out = dispatch_tool(req, None, |_| {}).await?;
        assert!(out.ok);
        assert_eq!(out.output.trim(), if wildcard { "//" } else { "//keep" });
    }
    Ok(())
}

#[tokio::test]
async fn exec_streams_both_pipes_spills_and_reports_nonzero_exit() -> Result<()> {
    let ws = Workspace::new()?;
    let text = "星舟".repeat(10000);
    fs::write(ws.root.path().join("input"), &text)?;
    #[cfg(unix)]
    let (shell, script, fail) = ("/bin/sh", "cat input; echo error >&2", "exit 7");
    #[cfg(windows)]
    let (shell, script, fail) = ("cmd.exe", "type input & echo error 1>&2", "exit /b 7");
    let exec = call("exec", json!({"command":script}));
    let mut req = ws.request(&exec);
    req.shell_override = Some(shell.into());
    let mut stream = String::new();
    let out = dispatch_tool(req, None, |chunk| stream.push_str(chunk)).await?;
    assert!(out.ok && out.file_change.is_none());
    assert_eq!(stream.matches('星').count(), 10000);
    assert!(stream.contains("error"));
    assert!(stream.starts_with(&out.output) && out.output.len() <= BLOB_SPILL_THRESHOLD);
    assert_eq!(ws.blob(&out)?, stream);
    let exec = call("exec", json!({"command":fail}));
    let mut req = ws.request(&exec);
    req.shell_override = Some(shell.into());
    let out = dispatch_tool(req, None, |_| {}).await?;
    assert!(!out.ok && out.summary.contains('7'));
    Ok(())
}

#[tokio::test]
async fn exec_cancels_from_stream_and_honors_timeout() -> Result<()> {
    let ws = Workspace::new()?;
    #[cfg(unix)]
    let (shell, script) = ("/bin/sh", "echo ready; sleep 60");
    #[cfg(windows)]
    let (shell, script) = ("powershell.exe", "echo ready; Start-Sleep -Seconds 60");
    let exec = call("exec", json!({"command":script}));
    let request = || {
        let mut req = ws.request(&exec);
        req.shell_override = Some(shell.into());
        req
    };
    let (tx, rx) = watch::channel(false);
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        dispatch_tool(request(), Some(rx), |_| {
            tx.send(true).unwrap();
        }),
    )
    .await
    .unwrap()?;
    assert!(!out.ok && out.summary.contains("取消") && out.output.contains("ready"));
    let mut req = request();
    req.exec_timeout = Some(Duration::from_millis(80));
    let started = Instant::now();
    let out = dispatch_tool(req, None, |_| {}).await?;
    assert!(!out.ok && out.summary.contains("超时"));
    assert!(out.duration_ms >= 80 && out.duration_ms <= started.elapsed().as_millis() as u64);
    Ok(())
}
