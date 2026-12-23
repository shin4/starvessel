use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use sv_daemon::{
    ipc::write_frame,
    keychain::{BoundSecret, MemorySecretBackend},
    ports::PeerControl,
    ChannelPrivilege::PrivilegedStdio,
    *,
};
use sv_llm::{LlmRequest, LlmStreamEvent as Event, ProviderProfile};
use sv_runtime::{storage::SessionStore, HandoffSpec};
use sv_types::*;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader, Lines},
    sync::mpsc,
};

pub const TEST_KEY: &str = "sv-fixture-secret-0012";
pub struct Llm(mpsc::UnboundedSender<mpsc::Sender<Event>>);
impl LlmPort for Llm {
    async fn stream_chat(
        &self,
        _: ProviderProfile,
        _: LlmRequest,
        _: BoundSecret,
        output: mpsc::Sender<Event>,
    ) -> Result<()> {
        self.0.send(output).unwrap();
        Ok(())
    }
}
pub struct Runtime(SessionStore);
impl RuntimePort for Runtime {
    fn storage(&self) -> &SessionStore {
        &self.0
    }
    fn peers(&self) -> Vec<PeerInfo> {
        vec![PeerInfo {
            id: "fixture".into(),
            name: "测试".into(),
            driver: PeerDriver::Acp,
            available: true,
            version: None,
        }]
    }
    async fn dispatch_tool(
        &self,
        req: sv_runtime::ToolDispatchRequest<'_>,
        cancel: Option<tokio::sync::watch::Receiver<bool>>,
        on_chunk: impl FnMut(&str) + Send,
    ) -> Result<sv_runtime::ToolExecution> {
        // Exercise high-impact approval through dispatch without ever invoking Git.
        if req.call.name == "exec" && req.call.args["command"] == "git push --force" {
            return Ok(sv_runtime::ToolExecution { ok: true, output: "simulated push".into(), ..Default::default() });
        }
        Ok(sv_runtime::dispatch_tool(req, cancel, on_chunk).await?)
    }
    async fn delegate(
        &self,
        _: PeerInfo,
        spec: HandoffSpec,
        _: mpsc::UnboundedReceiver<PeerControl>,
        out: mpsc::Sender<PeerEvent>,
    ) -> Result<()> {
        assert_eq!(spec.byok_secrets, [TEST_KEY]);
        assert!(!spec.scrub_wildcard_secrets);
        std::fs::write(spec.workspace_root.join("peer.txt"), "peer")?;
        out.send(PeerEvent::Completed {
            track_id: "t".into(), summary: "测试完成".into(), usage: PeerUsage::Unknown
        })
        .await
        .unwrap();
        Ok(())
    }
}

pub type Executor = Arc<EffectExecutor<Llm, Runtime, MemorySecretBackend>>;
pub fn fixture(home: &Path) -> (Executor, mpsc::UnboundedReceiver<mpsc::Sender<Event>>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let executor =
        EffectExecutor::new(home, Llm(tx), Runtime(SessionStore::new(home)), MemorySecretBackend::default()).unwrap();
    (executor, rx)
}
pub async fn call(exec: &Executor, cmd: Command) -> Value {
    exec.dispatch(PrivilegedStdio, cmd).await.unwrap().result
}
pub fn key(host: &str) -> Command {
    Command::KeychainSet { provider: "deepseek".into(), api_key: TEST_KEY.into(), allowed_host: host.into() }
}
pub fn send(id: &str) -> Command {
    Command::SendMessage { session_id: id.into(), text: "测试".into(), attachments: None, expected: None }
}
pub fn done(calls: Vec<ToolCallItem>) -> Event {
    Event::Done {
        finish_reason: if calls.is_empty() { sv_llm::FinishReason::Stop } else { sv_llm::FinishReason::ToolCalls },
        assembled_thought: None,
        usage: None,
        tool_calls: calls,
        truncated_tool_calls: false,
    }
}
pub async fn wait_idle(exec: &Executor, id: &str) {
    for _ in 0..1000 {
        if call(exec, Command::ListSessions)
            .await
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == id && r["active"] == false)
        {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    panic!("run did not settle")
}

pub struct Rpc<R, W> {
    pub lines: Lines<BufReader<R>>,
    pub writer: W,
    pub scopes: Vec<Value>,
    next: u64,
}
impl<R: AsyncRead + Unpin, W: AsyncWrite + Unpin> Rpc<R, W> {
    pub fn new(reader: R, writer: W) -> Self {
        Self { lines: BufReader::new(reader).lines(), writer, scopes: vec![], next: 0 }
    }
    pub async fn request(&mut self, cmd: Command) -> Value {
        let id = self.next;
        self.next += 1;
        write_frame(&mut self.writer, json!({"id":id,"command":cmd})).await.unwrap();
        loop {
            let line = self.lines.next_line().await.unwrap().unwrap();
            assert!(!line.contains(TEST_KEY));
            let frame: Value = serde_json::from_str(&line).unwrap();
            if let Some(scope) = frame.get("assetScope") {
                self.scopes.push(scope.clone());
                continue;
            }
            assert_eq!(frame["id"], id, "{frame}");
            return frame;
        }
    }
    pub async fn ok(&mut self, cmd: Command) -> Value {
        let reply = self.request(cmd).await;
        assert_eq!(reply["ok"], true, "{reply}");
        reply["result"].clone()
    }
}
