//! Route A runs with the user's privileges. Process groups and jobs manage lifetime only.
use crate::storage::{SessionStore, BLOB_SPILL_THRESHOLD};
use crate::{check_id, Result, RuntimeError};
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::{Duration, Instant};
use std::{env, io};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::watch;
#[cfg(unix)]
use tokio::time::timeout;

pub const TERMINATION_GRACE: Duration = Duration::from_secs(2);
pub const MAX_RULE_RUN_TIMEOUT: Duration = Duration::from_secs(30);
pub const RULE_FEEDBACK_MAX_BYTES: usize = 4 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct ShellSpec {
    pub program: String,
    pub args: &'static [&'static str],
}

pub fn resolve_windows_shell_from(
    override_shell: Option<&str>,
    exists: impl Fn(&str) -> bool,
) -> ShellSpec {
    let program = override_shell.filter(|s| !s.is_empty()).unwrap_or_else(|| {
        ["pwsh", "powershell.exe", "cmd.exe"]
            .into_iter()
            .find(|name| exists(name))
            .unwrap_or("cmd.exe")
    });
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap()
        .to_ascii_lowercase();
    let args: &[_] = match name.as_str() {
        "cmd" | "cmd.exe" => &["/D", "/S", "/C"],
        "pwsh" | "pwsh.exe" | "powershell" | "powershell.exe" => {
            &["-NoProfile", "-NonInteractive", "-Command"]
        }
        _ => &["-c"],
    };
    ShellSpec {
        program: program.into(),
        args,
    }
}

fn login_path() -> Option<OsString> {
    #[cfg(target_os = "macos")]
    return crate::login_path::adopted();
    #[cfg(not(target_os = "macos"))]
    None
}

pub(crate) fn unicode_env() -> impl Iterator<Item = (String, String)> {
    env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
}

pub(crate) fn executable(name: &str) -> Option<PathBuf> {
    let path = login_path().or_else(|| env::var_os("PATH"));
    env::split_paths(&path.unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|dir| dir.join(name))
        .find_map(|path| {
            #[cfg(windows)]
            let path = if path.extension().is_some() {
                path
            } else {
                path.with_extension("exe")
            };
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if path.metadata().ok()?.permissions().mode() & 0o111 == 0 {
                    return None;
                }
            }
            path.is_file().then_some(path)
        })
}

pub fn probe_default_shell(override_shell: Option<&str>) -> ShellSpec {
    #[cfg(windows)]
    {
        resolve_windows_shell_from(override_shell, |name| executable(name).is_some())
    }
    #[cfg(unix)]
    ShellSpec {
        program: override_shell
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                env::var("SHELL")
                    .ok()
                    .filter(|s| Path::new(s).is_absolute())
            })
            .unwrap_or_else(|| "/bin/sh".into()),
        args: &["-c"],
    }
}

pub fn build_scrubbed_env(
    base_env: impl IntoIterator<Item = (String, String)>,
    byok_secrets: &[String],
    scrub_wildcard_secrets: bool,
) -> Vec<(String, String)> {
    base_env
        .into_iter()
        .filter(|(key, value)| {
            let name = key.to_ascii_uppercase();
            !name.starts_with("STARVESSEL_")
                && !byok_secrets
                    .iter()
                    .any(|s| !s.is_empty() && value.contains(s))
                && !(scrub_wildcard_secrets
                    && (name.starts_with("AWS_")
                        || ["_TOKEN", "_KEY", "_SECRET"]
                            .iter()
                            .any(|s| name.ends_with(s))))
        })
        .collect()
}

pub(crate) fn prepare(
    cmd: &mut Command,
    root: &Path,
    secrets: &[String],
    wildcard: bool,
) -> Result<()> {
    let mut vars: Vec<_> = unicode_env().collect();
    if let Some(path) = login_path().and_then(|path| path.into_string().ok()) {
        vars.retain(|(key, _)| key != "PATH");
        vars.push(("PATH".into(), path));
    }
    cmd.current_dir(root.canonicalize()?)
        .env_clear()
        .envs(build_scrubbed_env(vars, secrets, wildcard));
    Ok(())
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::*,
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    // Tokio exposes the process handle but not the suspended primary thread.
    #[link(name = "ntdll")]
    extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    pub struct Job(OwnedHandle);
    impl Job {
        pub fn spawn(cmd: &mut Command) -> io::Result<(Self, Child)> {
            // SAFETY: the job is private, non-inheritable and owned exactly once.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let job = Self(OwnedHandle::from_raw_handle(handle));
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast(),
                    std::mem::size_of_val(&info) as u32,
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                let mut child = cmd
                    .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
                    .spawn()?;
                let process = child.raw_handle().unwrap();
                if AssignProcessToJobObject(handle, process) == 0 {
                    let error = io::Error::last_os_error();
                    let _ = child.start_kill();
                    return Err(error);
                }
                if NtResumeProcess(process) < 0 {
                    return Err(io::Error::other("无法恢复子进程"));
                }
                Ok((job, child))
            }
        }

        pub fn kill(&self) -> io::Result<()> {
            // SAFETY: the owned handle stays live throughout the call.
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }
}

pub struct SupervisedChild {
    pub(crate) child: Child,
    #[cfg(unix)]
    pgid: i32,
    #[cfg(windows)]
    job: windows::Job,
    closed: bool,
}

impl SupervisedChild {
    pub fn spawn(cmd: &mut Command) -> io::Result<Self> {
        cmd.kill_on_drop(true);
        #[cfg(unix)]
        let (child, pgid) = {
            // SAFETY: only async-signal-safe setpgid and errno access between fork and exec.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setpgid(0, 0) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let child = cmd.spawn()?;
            let pgid = child.id().unwrap() as i32;
            (child, pgid)
        };
        #[cfg(windows)]
        let (job, child) = windows::Job::spawn(cmd)?;
        Ok(Self {
            child,
            #[cfg(unix)]
            pgid,
            #[cfg(windows)]
            job,
            closed: false,
        })
    }

    pub fn id(&self) -> Option<u32> {
        self.child.id()
    }

    #[cfg(unix)]
    fn signal(&self, signal: i32) -> io::Result<()> {
        // SAFETY: setpgid succeeded before exec; negative PID addresses our group.
        if unsafe { libc::kill(-self.pgid, signal) } != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        Ok(())
    }

    fn clear_group(&mut self) -> io::Result<()> {
        if !self.closed {
            #[cfg(unix)]
            self.signal(libc::SIGKILL)?;
            #[cfg(windows)]
            self.job.kill()?;
            self.closed = true;
        }
        Ok(())
    }

    async fn shutdown(&mut self) -> io::Result<()> {
        // Darwin can briefly return EPERM for a group whose last member is exiting.
        #[cfg(target_os = "macos")]
        for ms in [1, 5, 20] {
            match self.clear_group() {
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                }
                result => return result,
            }
        }
        self.clear_group()
    }

    // A leader exiting normally can still leave descendants holding both pipes.
    pub async fn wait(&mut self) -> io::Result<ExitStatus> {
        let status = self.child.wait().await?;
        self.shutdown().await?;
        Ok(status)
    }

    pub async fn terminate(&mut self, grace: Duration) -> io::Result<ExitStatus> {
        #[cfg(unix)]
        if !self.closed && !grace.is_zero() {
            self.signal(libc::SIGTERM)?;
            if let Ok(status) = timeout(grace, self.wait()).await {
                return status;
            }
        }
        #[cfg(windows)]
        let _ = grace;
        self.shutdown().await?;
        self.child.wait().await
    }
}

impl Drop for SupervisedChild {
    fn drop(&mut self) {
        let _ = self.clear_group();
        let _ = self.child.try_wait();
    }
}

pub struct ExecSpec<'a> {
    pub workspace_root: PathBuf,
    pub command: String,
    pub shell: Option<String>,
    pub timeout: Duration,
    pub byok_secrets: Vec<String>,
    pub scrub_wildcard_secrets: bool,
    pub store: Option<(&'a SessionStore, &'a str)>,
}

impl ExecSpec<'_> {
    /// Two-minute command timeout by default. The host supplies all loaded BYOK secrets.
    pub fn new(root: impl Into<PathBuf>, command: impl Into<String>) -> Self {
        Self {
            workspace_root: root.into(),
            command: command.into(),
            shell: None,
            timeout: Duration::from_secs(120),
            byok_secrets: vec![],
            scrub_wildcard_secrets: false,
            store: None,
        }
    }
}

#[derive(Debug, Default)]
pub struct ExecOutput {
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    /// The callback gets the full stream even when no session store is attached.
    pub truncated: bool,
    pub text: String,
    pub blob: Option<String>,
}

// Match SessionStore's content-addressed blobs without keeping an unbounded log in RAM.
struct Spill {
    file: tokio::fs::File,
    path: tempfile::TempPath,
    digest: Sha256,
}

impl Spill {
    async fn new(store: &SessionStore, id: &str) -> Result<Self> {
        let dir = store.sessions_dir().join(format!("{id}.blobs"));
        tokio::fs::create_dir_all(&dir).await?;
        let (file, path) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
        Ok(Self {
            file: file.into(),
            path,
            digest: Sha256::new(),
        })
    }

    async fn write(&mut self, text: &str) -> io::Result<()> {
        self.digest.update(text);
        self.file.write_all(text.as_bytes()).await
    }

    async fn finish(mut self) -> io::Result<String> {
        self.file.flush().await?;
        self.file.sync_data().await?;
        drop(self.file);
        let name = format!("{}.txt", &hex::encode(self.digest.finalize())[..16]);
        let target = self.path.with_file_name(&name);
        self.path.persist(target).map_err(|e| e.error)?;
        Ok(format!("blobs/{name}"))
    }
}

// Keep incomplete code points separate per pipe. read_buf is cancellation safe.
async fn chunk(
    pipe: &mut (impl AsyncRead + Unpin),
    buf: &mut Vec<u8>,
) -> io::Result<Option<String>> {
    loop {
        let eof = pipe.read_buf(buf).await? == 0;
        if buf.is_empty() {
            return Ok(None);
        }
        let mut end = buf.len();
        if !eof {
            let mut tail = buf.as_slice();
            while let Err(e) = std::str::from_utf8(tail) {
                tail = &tail[e.valid_up_to()..];
                let Some(n) = e.error_len() else {
                    end -= tail.len();
                    break;
                };
                tail = &tail[n..];
            }
        }
        if end != 0 {
            let text = String::from_utf8_lossy(&buf[..end]).into_owned();
            buf.drain(..end);
            return Ok(Some(text));
        }
    }
}

async fn cancelled(mut rx: Option<watch::Receiver<bool>>) {
    if let Some(ref mut rx) = rx {
        if rx.wait_for(|v| *v).await.is_ok() {
            return;
        }
    }
    std::future::pending().await
}

pub struct RuleRunSpec<'a> {
    pub workspace_root: PathBuf,
    pub argv: &'a [String],
    /// Zero selects the 30-second maximum.
    pub timeout: Duration,
    pub byok_secrets: &'a [String],
    pub scrub_wildcard_secrets: bool,
}

#[derive(Debug, Default)]
pub struct RuleRunOutput {
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    /// Each pipe retains its own UTF-8 prefix, up to 32 KiB.
    pub stdout: String,
    pub stderr: String,
    pub feedback_stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
}

async fn capture_rule_pipe(
    mut pipe: impl AsyncRead + Unpin,
    output: &mut String,
) -> io::Result<()> {
    let mut buf = Vec::with_capacity(8192);
    while let Some(text) = chunk(&mut pipe, &mut buf).await? {
        let remaining = BLOB_SPILL_THRESHOLD - output.len();
        output.push_str(&text[..text.floor_char_boundary(remaining)]);
        if text.len() >= remaining {
            // Keep draining even when the preview ends inside a multibyte character.
            tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await?;
            break;
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn is_windows_batch_program(program: &str) -> bool {
    Path::new(program.trim_end_matches([' ', '.']))
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("bat") || ext.eq_ignore_ascii_case("cmd"))
}

#[test]
fn windows_batch_programs_include_trailing_spaces_and_dots() {
    for program in [
        "check.bat",
        "check.cmd",
        "check.bat ",
        "check.cmd.",
        "check.BAT . ",
        r"C:\a\foo.BAT . ",
    ] {
        assert!(is_windows_batch_program(program), "{program:?}");
    }
    assert!(!is_windows_batch_program("check.cmd.exe"));
    assert!(!is_windows_batch_program("cmd.exe"));
}

/// Execute one policy-approved rule. The caller owns trust and per-run trigger counts.
pub async fn run_static_rule_argv(
    spec: RuleRunSpec<'_>,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<RuleRunOutput> {
    let argv = spec.argv;
    if argv.first().is_none_or(|s| s.trim().is_empty())
        || argv
            .iter()
            .any(|s| s.contains('\0') || s.contains("${") || s.contains("{{"))
    {
        return Err(RuntimeError::Invalid(
            "规则命令必须提供静态参数和有效的程序名",
        ));
    }
    // Windows would implicitly launch cmd.exe for a batch file.
    #[cfg(windows)]
    if is_windows_batch_program(&argv[0]) {
        return Err(RuntimeError::Invalid("规则命令不能直接运行批处理文件"));
    }
    let mut out = RuleRunOutput::default();
    if cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
        out.cancelled = true;
        return Ok(out);
    }
    let limit = if spec.timeout.is_zero() {
        MAX_RULE_RUN_TIMEOUT
    } else {
        spec.timeout.min(MAX_RULE_RUN_TIMEOUT)
    };
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare(
        &mut cmd,
        &spec.workspace_root,
        spec.byok_secrets,
        spec.scrub_wildcard_secrets,
    )?;
    let started = Instant::now();
    let deadline = tokio::time::sleep(limit);
    let mut child = SupervisedChild::spawn(&mut cmd)?;
    let stdout = child.child.stdout.take().unwrap();
    let stderr = child.child.stderr.take().unwrap();
    let status = tokio::select! {
        biased;
        _ = cancelled(cancel) => { out.cancelled = true; None }
        _ = deadline => { out.timed_out = true; None }
        result = async {
            tokio::try_join!(
                child.wait(),
                capture_rule_pipe(stdout, &mut out.stdout),
                capture_rule_pipe(stderr, &mut out.stderr),
            )
        } => Some(result?.0),
    };
    out.exit_code = match status {
        Some(status) => status,
        None => child.terminate(TERMINATION_GRACE).await?,
    }
    .code();
    out.duration_ms = started.elapsed().as_millis() as u64;
    if out.exit_code != Some(0) {
        let text = if out.stderr.is_empty() {
            &out.stdout
        } else {
            &out.stderr
        };
        out.feedback_stderr = text[..text.floor_char_boundary(RULE_FEEDBACK_MAX_BYTES)].to_owned();
    }
    Ok(out)
}

pub async fn run_exec(
    spec: ExecSpec<'_>,
    cancel_rx: Option<watch::Receiver<bool>>,
    mut on_chunk: impl FnMut(&str) + Send,
) -> Result<ExecOutput> {
    let mut out = ExecOutput::default();
    if cancel_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
        out.cancelled = true;
        return Ok(out);
    }
    if let Some((_, id)) = spec.store {
        check_id(id)?;
    }
    let shell = probe_default_shell(spec.shell.as_deref());
    let mut cmd = Command::new(shell.program);
    cmd.args(shell.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    if shell.args.ends_with(&["/C"]) {
        cmd.raw_arg(format!("\"{}\"", spec.command));
    } else {
        cmd.arg(&spec.command);
    }
    #[cfg(unix)]
    cmd.arg(&spec.command);
    prepare(
        &mut cmd,
        &spec.workspace_root,
        &spec.byok_secrets,
        spec.scrub_wildcard_secrets,
    )?;
    let mut child = SupervisedChild::spawn(&mut cmd)?;
    let mut stdout = child.child.stdout.take().unwrap();
    let mut stderr = child.child.stderr.take().unwrap();
    let (mut a, mut b) = (Vec::with_capacity(8192), Vec::with_capacity(8192));
    let (mut read_out, mut read_err) = (true, true);
    let stop = cancelled(cancel_rx);
    let deadline = tokio::time::sleep(spec.timeout);
    tokio::pin!(stop, deadline);
    let mut status = None;
    let mut spill: Option<Spill> = None;
    while read_out || read_err || status.is_none() {
        let next = tokio::select! {
            _ = &mut stop => { out.cancelled = true; break; }
            _ = &mut deadline => { out.timed_out = true; break; }
            result = child.wait(), if status.is_none() => { status = Some(result?); continue; }
            text = chunk(&mut stdout, &mut a), if read_out => { let s = text?; read_out = s.is_some(); s }
            text = chunk(&mut stderr, &mut b), if read_err => { let s = text?; read_err = s.is_some(); s }
        };
        let Some(text) = next else { continue };
        on_chunk(&text);
        if let Some(file) = &mut spill {
            file.write(&text).await?;
            continue;
        }
        if out.truncated {
            continue;
        }
        out.text.push_str(&text);
        if out.text.len() > BLOB_SPILL_THRESHOLD {
            if let Some((store, id)) = spec.store {
                let mut file = Spill::new(store, id).await?;
                file.write(&out.text).await?;
                spill = Some(file);
            }
            out.truncated = true;
            out.text
                .truncate(out.text.floor_char_boundary(BLOB_SPILL_THRESHOLD));
        }
    }
    out.exit_code = match status {
        Some(status) => status,
        None => child.terminate(TERMINATION_GRACE).await?,
    }
    .code();
    if let Some(file) = spill {
        out.blob = Some(file.finish().await?);
    }
    Ok(out)
}
