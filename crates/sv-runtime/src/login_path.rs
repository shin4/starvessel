//! Finder and the Dock start apps with launchd's minimal PATH. Ask the user's login shell for theirs.
use crate::process::{build_scrubbed_env, probe_default_shell, unicode_env, SupervisedChild};
use std::{env, ffi::OsString, path::PathBuf, process::Stdio, sync::OnceLock, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const DEADLINE: Duration = Duration::from_secs(5);
const OUTPUT_LIMIT: usize = 1024 * 1024;
const MARK: &str = "__SV_LOGIN_ENV__";

static ADOPTED: OnceLock<()> = OnceLock::new();
static PATH: OnceLock<OsString> = OnceLock::new();

/// Read the login shell's PATH in the background, so startup never waits for a slow profile.
/// A terminal already provides the user's PATH, virtual environments included. Keep that one.
pub fn adopt_login_path() {
    if env::var_os("TERM").is_some() || ADOPTED.set(()).is_err() {
        return;
    }
    let read = || {
        let shell = probe_default_shell(None).program;
        let path = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()
            .and_then(|rt| rt.block_on(read_path(&shell, DEADLINE)));
        let _ = PATH.set(path.unwrap_or_else(fallback));
    };
    if std::thread::Builder::new().spawn(read).is_err() {
        let _ = PATH.set(fallback());
    }
}

/// Only a tool lookup within the first moments of a desktop launch waits here, at most `DEADLINE`.
pub(crate) fn adopted() -> Option<OsString> {
    ADOPTED.get().map(|_| PATH.wait().clone())
}

// Many people set PATH in .zshrc, which only an interactive shell reads.
async fn read_path(shell: &str, limit: Duration) -> Option<OsString> {
    let mut cmd = Command::new(shell);
    cmd.args(["-l", "-i", "-c"])
        .arg(format!("printf {MARK}; /usr/bin/env -0; printf {MARK}"))
        .env_clear()
        .envs(build_scrubbed_env(unicode_env(), &[], false))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = SupervisedChild::spawn(&mut cmd).ok()?;
    let mut pipe = child.child.stdout.take()?;
    let mut out = Vec::new();
    // Stop at the closing marker: a profile's background job can hold the pipe open.
    // Dropping the child ends its whole process group, also past the deadline.
    timeout(limit, async {
        while out.len() < OUTPUT_LIMIT && pipe.read_buf(&mut out).await.ok()? != 0 {
            if let Some(path) = parse(&out) {
                return Some(path);
            }
        }
        None
    })
    .await
    .ok()?
}

fn parse(out: &[u8]) -> Option<OsString> {
    let text = String::from_utf8_lossy(out);
    let (vars, _) = text.split_once(MARK)?.1.split_once(MARK)?;
    vars.split('\0')
        .find_map(|var| var.strip_prefix("PATH="))
        .filter(|path| !path.is_empty())
        .map(Into::into)
}

fn fallback() -> OsString {
    let current = env::var_os("PATH").unwrap_or_default();
    let dirs = ["/opt/homebrew/bin", "/usr/local/bin"]
        .map(PathBuf::from)
        .into_iter()
        .chain(env::home_dir().map(|home| home.join(".local/bin")))
        .chain(env::split_paths(&current));
    env::join_paths(dirs).unwrap_or(current)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, time::Instant};

    async fn read(body: &str, limit: Duration) -> Option<OsString> {
        let tmp = tempfile::tempdir().unwrap();
        let shell = tmp.path().join("shell");
        fs::write(&shell, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&shell, fs::Permissions::from_mode(0o755)).unwrap();
        read_path(shell.to_str().unwrap(), limit).await
    }

    #[tokio::test]
    async fn reads_path_from_a_noisy_interactive_login_shell() {
        let body = r#"[ "$1 $2 $3" = "-l -i -c" ] || exit 1
echo "PATH=/noise"; export PATH="/my tools/星舟:/usr/bin"; sleep 60 & eval "$4"; wait"#;
        let start = Instant::now();
        assert_eq!(
            read(body, Duration::from_secs(20)).await.unwrap(),
            "/my tools/星舟:/usr/bin"
        );
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    async fn gives_up_on_stuck_broken_or_missing_shells() {
        let start = Instant::now();
        assert_eq!(read("sleep 60", Duration::from_millis(200)).await, None);
        assert!(start.elapsed() < Duration::from_secs(10));
        assert_eq!(read("exit 1", DEADLINE).await, None);
        assert_eq!(read_path("/nonexistent/shell", DEADLINE).await, None);
    }

    #[test]
    fn fallback_keeps_the_current_path() {
        let path = fallback();
        let dirs: Vec<_> = env::split_paths(&path).collect();
        assert_eq!(dirs[0], PathBuf::from("/opt/homebrew/bin"));
        let current = env::var_os("PATH").unwrap();
        assert!(dirs.ends_with(&env::split_paths(&current).collect::<Vec<_>>()));
    }
}
