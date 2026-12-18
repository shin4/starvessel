mod common;
use std::{cell::RefCell, fs, time::Duration};
use sv_runtime::{storage::SessionStore, tools::WorkspaceTools, *};
use tokio::{
    process::Command,
    sync::watch,
    time::{sleep, timeout},
};

#[test]
fn scrub_only_loaded_secrets_by_default() {
    let base = [
        ("StarVessel_TRACE", "1"),
        ("STARVESSEL_TOKEN", "x"),
        ("opaque", "loaded"),
        ("URL", "abc:loaded:xyz"),
        ("HOME", "h"),
        ("PATH", "p"),
        ("GITHUB_TOKEN", "gh"),
        ("aWs_REGION", "us"),
        ("api_kEy", "unused"),
        ("x_secrET", "unused"),
        ("KEY_SUFFIX", "keep"),
        ("NOTSTARVESSEL_X", "keep"),
    ]
    .map(|(k, v)| (k.to_owned(), v.to_owned()));
    let scrub = |on| build_scrubbed_env(base.clone(), &["".into(), "loaded".into()], on);
    assert_eq!(scrub(false), base[4..]);
    assert_eq!(scrub(true), [&base[4..6], &base[10..]].concat());
}

#[test]
fn shell_probe_short_circuits_in_order() {
    let order = ["pwsh", "powershell.exe", "cmd.exe"];
    for (i, want) in order.iter().enumerate() {
        let seen = RefCell::new(Vec::new());
        let shell = resolve_windows_shell_from(None, |s| {
            seen.borrow_mut().push(s.to_owned());
            s == *want
        });
        assert_eq!(seen.into_inner(), order[..=i]);
        assert_eq!(shell.program, *want);
    }
    let custom = r"C:\Tools\pwsh.exe";
    let shell = resolve_windows_shell_from(Some(custom), |_| panic!());
    assert_eq!(shell.program, custom);
    assert_eq!(shell.args.last(), Some(&"-Command"));
}

#[cfg(unix)]
#[tokio::test]
async fn process_group_reaps_even_when_grandchild_ignores_term() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("pid");
    for drop_only in [false, true] {
        let mut cmd = Command::new("/bin/sh");
        cmd.current_dir(tmp.path())
            .args(["-c", "trap '' TERM; sleep 60 & echo $! > pid; wait"]);
        let mut child = SupervisedChild::spawn(&mut cmd)?;
        let pid = child.id().unwrap();
        let grandchild = wait_for_pid(&path).await;
        assert_eq!(unsafe { libc::getpgid(grandchild as i32) }, pid as i32);
        if !drop_only {
            child.terminate(Duration::from_millis(50)).await?;
        }
        drop(child);
        common::assert_gone(pid).await;
        common::assert_gone(grandchild).await;
        fs::remove_file(&path)?;
    }
    Ok(())
}

async fn wait_for_pid(path: &std::path::Path) -> u32 {
    timeout(Duration::from_secs(5), async {
        loop {
            if let Some(pid) = fs::read_to_string(path)
                .ok()
                .and_then(|s| s.trim().parse().ok())
            {
                return pid;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

#[cfg(windows)]
#[tokio::test]
async fn windows_job_terminates_tree_on_stop_and_drop() -> Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.args(["--exact", "windows_job_terminates_tree_on_stop_and_drop"]);
    if let Some(role) = std::env::var_os("SV_TEST_ROLE") {
        if role == "parent" {
            let mut child = cmd.env("SV_TEST_ROLE", "leaf").spawn()?;
            fs::write("pid", child.id().unwrap().to_string())?;
            child.wait().await?;
        } else {
            sleep(Duration::from_secs(60)).await;
        }
        return Ok(());
    }
    for drop_only in [false, true] {
        let dir = tempfile::tempdir()?;
        let mut child =
            SupervisedChild::spawn(cmd.current_dir(dir.path()).env("SV_TEST_ROLE", "parent"))?;
        let pid = child.id().unwrap();
        let leaf = wait_for_pid(&dir.path().join("pid")).await;
        assert!(!common::gone(pid) && !common::gone(leaf));
        if !drop_only {
            child.terminate(Duration::ZERO).await?;
        }
        drop(child);
        common::assert_gone(pid).await;
        common::assert_gone(leaf).await;
    }
    Ok(())
}

#[tokio::test]
async fn exec_streams_both_pipes_and_spills_full_utf8() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let store = SessionStore::new(tmp.path().join("home"));
    let tools = WorkspaceTools::new(tmp.path(), &store, "s", "t")?;
    let content = "星舟".repeat(10000);
    fs::write(tmp.path().join("input"), &content)?;
    #[cfg(unix)]
    let mut spec = tools.exec_command("cat input; printf 'err\\377' >&2; exit 7");
    #[cfg(windows)]
    let mut spec = tools.exec_command("type input & echo err 1>&2 & exit /b 7");
    spec.shell = Some(if cfg!(unix) { "/bin/sh" } else { "cmd.exe" }.into());
    let mut stream = String::new();
    let out = run_exec(spec, None, |s| stream.push_str(s)).await?;
    assert_eq!(out.exit_code, Some(7));
    assert!(stream.contains("err"));
    assert_eq!(stream.matches('星').count(), 10000);
    #[cfg(unix)]
    assert_eq!(stream.matches('�').count(), 1);
    assert!(out.truncated && out.text.len() <= 32768 && stream.starts_with(&out.text));
    let path = store
        .sessions_dir()
        .join(format!("s.{}", out.blob.as_ref().unwrap()));
    assert_eq!(fs::read_to_string(path)?, stream);
    assert_eq!(
        out.blob,
        store.spill_blob_if_large("s", stream.as_bytes(), "txt")?
    );
    Ok(())
}

#[tokio::test]
async fn exec_without_store_keeps_streaming_past_preview_limit() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    for length in [32768, 65536] {
        fs::write(tmp.path().join("input"), vec![b'a'; length])?;
        let (shell, script) = if cfg!(windows) {
            ("cmd.exe", "type input")
        } else {
            ("/bin/sh", "cat input")
        };
        let mut spec = ExecSpec::new(tmp.path(), script);
        spec.shell = Some(shell.into());
        let mut seen = 0;
        let out = run_exec(spec, None, |s| seen += s.len()).await?;
        assert_eq!(seen, length);
        assert_eq!(out.text.len(), 32768);
        assert_eq!(out.truncated, length > 32768);
        assert!(out.blob.is_none());
    }
    Ok(())
}

#[tokio::test]
async fn exec_timeout_and_watch_cancellation() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (tx, rx) = watch::channel(false);
    #[cfg(windows)]
    let (shell, script) = ("powershell.exe", "echo ready; Start-Sleep -Seconds 60");
    #[cfg(unix)]
    let (shell, script) = ("/bin/sh", "echo ready; sleep 60");
    let make = || {
        let mut spec = ExecSpec::new(tmp.path(), script);
        spec.shell = Some(shell.into());
        spec
    };
    let mut spec = make();
    spec.timeout = Duration::from_millis(80);
    let out = run_exec(spec, None, |_| {}).await?;
    assert!(out.timed_out && !out.cancelled);
    let out = timeout(
        Duration::from_secs(10),
        run_exec(make(), Some(rx.clone()), |_| {
            tx.send(true).unwrap();
        }),
    )
    .await
    .unwrap()?;
    assert!(out.cancelled && !out.timed_out);
    let out = run_exec(make(), Some(rx), |_| panic!()).await?;
    assert!(out.cancelled && out.exit_code.is_none());
    Ok(())
}
