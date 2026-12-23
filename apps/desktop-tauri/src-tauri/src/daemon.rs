use crate::asset::{AssetScope, SharedScope};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, io,
    path::Path,
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot, watch, Notify},
    time::{interval, sleep, timeout},
};

type Reply = Result<Value, String>;
type Request = (Value, oneshot::Sender<Reply>);
const OFFLINE: &str = "星舟服务未连接";

pub struct DaemonBridge {
    requests: mpsc::Sender<Request>,
    stop: watch::Sender<()>,
    online: watch::Sender<bool>,
    retry: Arc<Notify>,
}

fn daemon_command() -> Command {
    let name = if cfg!(windows) { "sv.exe" } else { "sv" };
    let bin = env::var_os("SV_DAEMON_BIN")
        .map(Into::into)
        .unwrap_or_else(|| {
            let sibling = env::current_exe()
                .expect("无法定位桌面程序")
                .with_file_name(name);
            if cfg!(debug_assertions) && !sibling.is_file() {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../../target/debug")
                    .join(name)
            } else {
                sibling
            }
        });
    let mut command = Command::new(bin);
    command.args(["daemon", "--stdio"]);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    command
}

impl DaemonBridge {
    pub fn start(scope: SharedScope, emit: impl Fn(Value) + Send + Sync + 'static) -> Self {
        Self::spawn(daemon_command(), scope, emit)
    }

    fn spawn(
        mut command: Command,
        scope: SharedScope,
        emit: impl Fn(Value) + Send + Sync + 'static,
    ) -> Self {
        let (requests, mut rx) = mpsc::channel(64);
        let (stop, mut stopping) = watch::channel(());
        let online = watch::Sender::new(true);
        let retry = Arc::new(Notify::new());
        let bridge = Self {
            requests,
            stop,
            online: online.clone(),
            retry: retry.clone(),
        };
        tauri::async_runtime::spawn(async move {
            command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true);
            loop {
                if let Ok(mut child) = command.spawn() {
                    let input = child.stdin.take().unwrap();
                    let output = child.stdout.take().unwrap();
                    // Dropping the last bridge also wakes changed(). Cancel I/O before waiting for EOF.
                    let stopped = tokio::select! {
                        _ = stopping.changed() => true,
                        _ = serve(input, output, &mut rx, &scope, &emit) => false,
                    };
                    *scope.write().unwrap() = AssetScope::default();
                    if !stopped {
                        eprintln!("{OFFLINE}");
                        online.send_replace(false);
                    }
                    // The next daemon needs this one's lock.
                    if timeout(Duration::from_secs(1), child.wait()).await.is_err() {
                        let _ = child.kill().await;
                    }
                    if stopped {
                        return;
                    }
                } else {
                    eprintln!("无法启动星舟服务，请检查 SV_DAEMON_BIN");
                    online.send_replace(false);
                }
                // Fail requests until the user retries, so a daemon that cannot start never loops.
                loop {
                    tokio::select! {
                        biased;
                        _ = stopping.changed() => return,
                        _ = retry.notified() => break,
                        request = rx.recv() => if request.is_none() { return },
                    }
                }
                online.send_replace(true);
            }
        });
        bridge
    }

    /// False from the moment the daemon is lost until the user retries.
    pub fn online(&self) -> watch::Receiver<bool> {
        self.online.subscribe()
    }

    /// Start a new daemon if the last one is gone. Requests sent after this wait for it.
    pub fn reconnect(&self) {
        if !*self.online.borrow() {
            self.retry.notify_one();
        }
    }

    pub async fn rpc(&self, command: Value) -> Reply {
        let (tx, rx) = oneshot::channel();
        self.requests
            .send((command, tx))
            .await
            .map_err(|_| OFFLINE)?;
        rx.await.map_err(|_| OFFLINE)?
    }

    /// Sessions with a run in progress, including one waiting for a decision.
    pub async fn active_sessions(&self) -> Vec<String> {
        let list = self.rpc(json!({"kind": "list_sessions"}));
        let Ok(Ok(rows)) = timeout(Duration::from_secs(2), list).await else {
            return Vec::new();
        };
        let rows = rows.as_array().into_iter().flatten();
        rows.filter(|row| row["active"] == true)
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect()
    }

    /// Killing the daemon mid-run orphans its commands on macOS, so let runs settle first.
    async fn stop_runs(&self) {
        let mut cancelled = HashSet::new();
        loop {
            let active = self.active_sessions().await;
            if active.is_empty() {
                return;
            }
            for id in active {
                if cancelled.insert(id.clone()) {
                    let _ = self
                        .rpc(json!({"kind": "cancel_run", "session_id": id}))
                        .await;
                }
            }
            sleep(Duration::from_millis(50)).await;
        }
    }

    pub async fn shutdown(&self) {
        // Commands get two seconds between SIGTERM and SIGKILL.
        let _ = timeout(Duration::from_secs(5), self.stop_runs()).await;
        let _ = self.stop.send(());
        self.requests.closed().await;
    }
}

fn encode(id: u64, command: Value) -> io::Result<Vec<u8>> {
    let mut frame = serde_json::to_vec(&json!({"id": id, "command": command}))?;
    frame.push(b'\n');
    Ok(frame)
}

async fn serve(
    mut input: ChildStdin,
    output: ChildStdout,
    requests: &mut mpsc::Receiver<Request>,
    scope: &SharedScope,
    emit: &impl Fn(Value),
) -> io::Result<()> {
    let mut lines = BufReader::new(output).lines();
    let hello = json!({"kind": "hello", "proto_version": 1, "build_id": env!("CARGO_PKG_VERSION")});
    input.write_all(&encode(0, hello)?).await?;
    let ack = timeout(Duration::from_secs(5), lines.next_line())
        .await??
        .ok_or(io::ErrorKind::UnexpectedEof)?;
    let ack: Value = serde_json::from_str(&ack)?;
    let result = &ack["result"];
    let version = result
        .get("proto_version")
        .or_else(|| result.get("protoVersion"));
    if ack["id"] != 0 || ack["ok"] != true || version.is_some_and(|v| v != 1) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut pending = HashMap::new();
    let mut id = 0u64;
    let mut tick = interval(Duration::from_millis(30));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut delta = None;
    let (mut buffer, mut sent) = (Vec::new(), 0);
    loop {
        tokio::select! {
            Some((command, reply)) = requests.recv(), if buffer.is_empty() => {
                id += 1;
                buffer = encode(id, command)?;
                pending.insert(id, reply);
            }
            // Keep draining stdout even when a large request fills the stdin pipe.
            written = input.write(&buffer[sent..]), if !buffer.is_empty() => {
                let count = written?;
                if count == 0 { return Err(io::ErrorKind::WriteZero.into()); }
                sent += count;
                if sent == buffer.len() { buffer = Vec::new(); sent = 0; }
            }
            line = lines.next_line() => {
                let Some(line) = line? else {
                    if let Some(event) = delta { emit(event); }
                    return Ok(());
                };
                let mut frame: Value = serde_json::from_str(&line)?;
                if let Some(id) = frame["id"].as_u64() {
                    if let Some(reply) = pending.remove(&id) {
                        let result = if frame["ok"] == true {
                            Ok(frame["result"].take())
                        } else {
                            let error = &frame["error"];
                            Err(error.as_str().or_else(|| error["message"].as_str()).unwrap_or("请求失败").into())
                        };
                        let _ = reply.send(result);
                    }
                } else if let Some(event) = frame.get_mut("event") {
                    dispatch(event.take(), &mut delta, emit);
                } else if let Some(roots) = frame.get("assetScope") {
                    *scope.write().unwrap() = AssetScope::from_daemon(roots);
                }
            }
            _ = tick.tick(), if delta.is_some() => emit(delta.take().unwrap()),
        }
    }
}

// Only adjacent chunks of the same stream may share one WebView event.
fn dispatch(event: Value, queued: &mut Option<Value>, emit: &impl Fn(Value)) {
    let part = &event["delta"];
    let chunk = event["kind"] == "delta"
        && matches!(part["kind"].as_str(), Some("text_delta" | "thought_delta"))
        && part["chunk"].is_string();
    if let Some(mut prev) = queued.take() {
        if chunk
            && prev["sessionId"] == event["sessionId"]
            && prev["delta"]["entryId"] == part["entryId"]
            && prev["delta"]["kind"] == part["kind"]
        {
            if let Value::String(text) = &mut prev["delta"]["chunk"] {
                text.push_str(part["chunk"].as_str().unwrap());
            }
            *queued = Some(prev);
            return;
        }
        emit(prev);
    }
    if chunk {
        *queued = Some(event);
    } else {
        emit(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stdio_roundtrip() {
        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(workspace.path().join("test.png"), b"image").unwrap();
        let mut mock = Command::new("node");
        mock.arg("tests/stdio.cjs")
            .arg(workspace.path())
            .arg(env!("CARGO_PKG_VERSION"));
        let scope = SharedScope::default();
        let (tx, events) = std::sync::mpsc::channel();
        let bridge = DaemonBridge::spawn(mock, scope.clone(), move |event| tx.send(event).unwrap());
        let selected = || scope.read().unwrap().resolve_file("test.png");
        assert!(selected().is_none());
        let search = json!({"kind":"search_sessions", "query": "y\n".repeat(131072)});
        let (sessions, hits) = timeout(Duration::from_secs(8), async {
            tokio::join!(
                bridge.rpc(json!({"kind":"list_sessions"})),
                bridge.rpc(search)
            )
        })
        .await
        .unwrap();
        assert_eq!(sessions.unwrap(), json!({"assetScope":{"workspace":null}}));
        assert_eq!(hits.unwrap_err(), "搜索不可用");
        let mut events: Vec<_> = events.try_iter().collect();
        assert_eq!(
            events.pop().unwrap(),
            json!({"kind":"loop_beat","sessionId":"s"})
        );
        let text: String = events
            .iter()
            .map(|e| e["delta"]["chunk"].as_str().unwrap())
            .collect();
        assert_eq!(text, "x".repeat(262144) + "星舟");
        assert_eq!(
            selected(),
            Some(workspace.path().join("test.png").canonicalize().unwrap())
        );
        bridge.shutdown().await;
        assert!(workspace.path().join("closed").exists());
        assert!(selected().is_none());
        assert!(bridge.rpc(json!({})).await.is_err());
    }

    #[tokio::test]
    async fn shutdown_waits_for_cancelled_runs() {
        let temp = tempfile::tempdir().unwrap();
        let log = temp.path().join("log");
        let mut mock = Command::new("node");
        mock.arg("tests/quit.cjs").env("SV_QUIT_LOG", &log);
        let bridge = DaemonBridge::spawn(mock, SharedScope::default(), |_| {});
        assert_eq!(bridge.active_sessions().await, ["busy"]);
        bridge.shutdown().await;
        assert_eq!(
            std::fs::read_to_string(log).unwrap(),
            "cancel busy\nsettled\nclosed\n"
        );
        assert!(bridge.active_sessions().await.is_empty());
    }

    #[tokio::test]
    async fn reconnect_starts_a_new_daemon() {
        let temp = tempfile::tempdir().unwrap();
        let mut mock = Command::new("node");
        mock.arg("tests/quit.cjs")
            .env("SV_QUIT_LOG", temp.path().join("log"));
        let bridge = DaemonBridge::spawn(mock, SharedScope::default(), |_| {});
        let mut online = bridge.online();
        let list = || bridge.rpc(json!({"kind": "list_sessions"}));
        // Pressing retry while connected must not queue a restart.
        bridge.reconnect();
        for _ in 0..2 {
            assert!(list().await.is_ok());
            let crash = bridge.rpc(json!({"kind": "crash"})).await;
            assert_eq!(crash.unwrap_err(), OFFLINE);
            online.wait_for(|online| !online).await.unwrap();
            assert_eq!(list().await.unwrap_err(), OFFLINE);
            bridge.reconnect();
        }
        assert!(list().await.is_ok());
        bridge.shutdown().await;
    }

    #[tokio::test]
    async fn missing_daemon_stays_offline_and_quits() {
        let mock = Command::new("/nonexistent/sv");
        let bridge = DaemonBridge::spawn(mock, SharedScope::default(), |_| {});
        for _ in 0..2 {
            assert_eq!(bridge.rpc(json!({})).await.unwrap_err(), OFFLINE);
            bridge.reconnect();
        }
        timeout(Duration::from_secs(1), bridge.shutdown())
            .await
            .unwrap();
    }
}
