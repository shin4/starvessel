use crate::{keychain::SecretBackend, lock::DaemonLock, ChannelPrivilege::*, *};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use sv_types::{Command, ServerEvent, PROTO_VERSION};
#[cfg(windows)]
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::watch,
};

pub const WINDOWS_PIPE_SDDL: &str = "D:P(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BA)";
pub const IDLE_GRACE: Duration = Duration::from_secs(30);

pub fn default_socket(home: &Path) -> PathBuf {
    #[cfg(unix)]
    {
        home.join("run/daemon.sock")
    }
    #[cfg(windows)]
    {
        use sha2::{Digest, Sha256};
        let path = home.canonicalize().unwrap_or_else(|_| home.into());
        let hash = hex::encode(Sha256::digest(path.as_os_str().as_encoded_bytes()));
        format!(r"\\.\pipe\starvessel-v2-{}", &hash[..20]).into()
    }
}

#[cfg(windows)]
pub fn create_pipe(pipe_name: &Path, first: bool) -> io::Result<NamedPipeServer> {
    use std::{ffi::c_void, ptr::null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{
            Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
            SECURITY_ATTRIBUTES,
        },
    };
    let mut opts = ServerOptions::new();
    opts.first_pipe_instance(first).reject_remote_clients(true);
    let sddl: Vec<_> = WINDOWS_PIPE_SDDL.encode_utf16().chain([0]).collect();
    let mut descriptor = null_mut();
    // SAFETY: the terminated input and descriptor out-pointer live through conversion.
    // CreateNamedPipeW copies the descriptor synchronously. Free it on either outcome.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let result = opts.create_with_security_attributes_raw(pipe_name, &mut sa as *mut _ as *mut c_void);
        LocalFree(descriptor);
        result
    }
}

pub struct ExternalServer {
    path: PathBuf,
    _lock: DaemonLock,
    #[cfg(unix)]
    listener: tokio::net::UnixListener,
    #[cfg(windows)]
    listener: NamedPipeServer,
}

#[cfg(unix)]
impl Drop for ExternalServer {
    fn drop(&mut self) {
        use std::os::unix::fs::FileTypeExt;
        if self.path.symlink_metadata().is_ok_and(|m| m.file_type().is_socket()) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

#[cfg(unix)]
fn remove_stale_socket(path: &Path) -> io::Result<()> {
    use std::{
        io::ErrorKind::{AddrInUse, ConnectionRefused, NotFound},
        os::unix::{
            fs::{FileTypeExt, MetadataExt},
            net::UnixStream,
        },
    };
    let original = path.symlink_metadata()?;
    if !original.file_type().is_socket() {
        return Err(AddrInUse.into());
    }
    // Concurrent child startup can briefly keep a closed listener alive until exec.
    let mut delays = [10, 20, 40, 80, 160, 320].into_iter();
    loop {
        match UnixStream::connect(path) {
            Err(e) if e.kind() == NotFound => return Ok(()),
            Err(e) if e.kind() == ConnectionRefused => break,
            _ => std::thread::sleep(Duration::from_millis(delays.next().ok_or(AddrInUse)?)),
        }
    }
    // Do not unlink a replacement that appeared during the probes.
    let current = path.symlink_metadata()?;
    if !current.file_type().is_socket() || current.dev() != original.dev() || current.ino() != original.ino() {
        return Err(AddrInUse.into());
    }
    std::fs::remove_file(path)
}

impl ExternalServer {
    pub fn bind(lock: DaemonLock, path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        let listener = {
            use std::{fs, os::unix::fs::PermissionsExt};
            if let Err(e) = remove_stale_socket(path) {
                if e.kind() != io::ErrorKind::NotFound {
                    return Err(e);
                }
            }
            let listener = tokio::net::UnixListener::bind(path)?;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
            listener
        };
        #[cfg(windows)]
        let listener = create_pipe(path, true)?;
        Ok(Self { path: path.into(), _lock: lock, listener })
    }
    async fn accept(&mut self) -> io::Result<impl AsyncRead + AsyncWrite + Send + Unpin + 'static> {
        #[cfg(unix)]
        {
            Ok(self.listener.accept().await?.0)
        }
        #[cfg(windows)]
        {
            self.listener.connect().await?;
            let next = create_pipe(&self.path, false)?;
            Ok(std::mem::replace(&mut self.listener, next))
        }
    }
    pub async fn serve<L: LlmPort, R: RuntimePort, B: SecretBackend>(
        mut self,
        executor: Arc<EffectExecutor<L, R, B>>,
    ) -> io::Result<()> {
        let mut clients = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                stream = self.accept() => {
                    let (r, w) = tokio::io::split(stream?);
                    let client = executor.clone();
                    let active = client.active();
                    clients.spawn(async move {
                        let _active = active;
                        let _ = connection(client, ExternalIpc, r, w).await;
                    });
                }
                _ = clients.join_next(), if !clients.is_empty() => {}
            }
        }
    }
}

pub async fn connect_external_ipc(path: &Path) -> io::Result<impl AsyncRead + AsyncWrite + Unpin + Send> {
    #[cfg(unix)]
    {
        tokio::net::UnixStream::connect(path).await
    }
    #[cfg(windows)]
    {
        for _ in 0..100 {
            match ClientOptions::new().open(path) {
                Err(e) if e.raw_os_error() == Some(windows_sys::Win32::Foundation::ERROR_PIPE_BUSY as i32) => {
                    tokio::time::sleep(Duration::from_millis(10)).await
                }
                result => return result,
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }
}

pub fn hello() -> Command {
    Command::Hello { proto_version: PROTO_VERSION, build_id: env!("CARGO_PKG_VERSION").into() }
}
pub async fn write_frame(w: &mut (impl AsyncWrite + Unpin), frame: Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(&frame)?;
    bytes.push(b'\n');
    w.write_all(&bytes).await?;
    w.flush().await
}

#[derive(Deserialize)]
struct Request {
    id: u64,
    command: Value,
}

fn session(event: &ServerEvent) -> &str {
    use ServerEvent::*;
    match event {
        Delta { session_id, .. }
        | LoopBeat { session_id, .. }
        | ContextSnapshot { session_id, .. }
        | ConfirmNeeded { session_id, .. }
        | HookApplied { session_id, .. }
        | PeerLog { session_id, .. }
        | PeerTrack { session_id, .. } => session_id,
    }
}

// True for normal EOF. A failed handshake closes this connection immediately.
async fn connection<L: LlmPort, R: RuntimePort, B: SecretBackend>(
    executor: Arc<EffectExecutor<L, R, B>>,
    channel: ChannelPrivilege,
    r: impl AsyncRead + Unpin,
    mut w: impl AsyncWrite + Unpin,
) -> io::Result<bool> {
    let mut lines = BufReader::new(r).lines();
    let mut live = executor.events();
    let mut subscriptions = HashMap::<String, u64>::new();
    let mut first = true;
    loop {
        let line = tokio::select! {
            line = lines.next_line() => line?,
            event = live.recv(), if !subscriptions.is_empty() => {
                let (seq, event) = event.map_err(|_| io::ErrorKind::ConnectionAborted)?;
                if subscriptions.get(session(&event)).is_some_and(|n| seq > *n) {
                    write_frame(&mut w, json!({"event":event})).await?;
                }
                continue;
            }
        };
        let Some(line) = line else { return Ok(true) };
        let Request { id, command } = serde_json::from_str(&line).map_err(|_| io::ErrorKind::InvalidData)?;
        let command = serde_json::from_value(command);
        let subscribe = match &command {
            Ok(Command::Subscribe { session_id, .. }) => Some(session_id.clone()),
            Ok(Command::Unsubscribe { session_id }) => {
                subscriptions.remove(session_id);
                None
            }
            _ => None,
        };
        let result = if first && !matches!(command, Ok(Command::Hello { .. })) {
            Err(DaemonError::ProtocolMismatch)
        } else if let Ok(command) = command {
            if subscribe.is_some() && subscriptions.is_empty() {
                live = executor.events();
            }
            executor.dispatch(channel, command).await
        } else {
            Err(DaemonError::Invalid)
        };
        match result {
            Ok(reply) => {
                if let Some(sid) = subscribe {
                    subscriptions.insert(sid, reply.sequence);
                }
                if channel == PrivilegedStdio {
                    if let Some(scope) = reply.asset_scope {
                        write_frame(&mut w, json!({"assetScope":scope})).await?;
                    }
                }
                write_frame(&mut w, json!({"id":id,"ok":true,"result":reply.result})).await?;
                for event in reply.events {
                    write_frame(&mut w, json!({"event":event})).await?;
                }
            }
            Err(e) => {
                write_frame(&mut w, json!({"id":id,"ok":false,"error":{"code":e.code(),"message":e.to_string()}}))
                    .await?;
                if first || matches!(e, DaemonError::ProtocolMismatch) {
                    return Ok(false);
                }
            }
        }
        first = false;
    }
}

pub async fn serve_stdio<L: LlmPort, R: RuntimePort, B: SecretBackend>(
    executor: Arc<EffectExecutor<L, R, B>>,
    reader: impl AsyncRead + Unpin,
    writer: impl AsyncWrite + Unpin,
    idle_grace: Duration,
    mut shutdown_rx: watch::Receiver<bool>,
) -> io::Result<()> {
    let mut activity = executor.activity.subscribe();
    tokio::select! {
        _ = shutdown_rx.wait_for(|v| *v) => Ok(()),
        result = async {
            if connection(executor.clone(), PrivilegedStdio, reader, writer).await? {
                loop {
                    let idle = *activity.borrow_and_update() == 0;
                    tokio::select!{
                        biased;
                        _ = activity.changed() => continue,
                        _ = tokio::time::sleep(idle_grace), if idle => break,
                    }
                }
            }
            Ok(())
        } => result,
    }
}
