use crate::{keychain::BoundSecret, DaemonError::*, Result};
use std::future::{poll_fn, Future};
use std::path::Path;
use sv_llm::{LlmClient, LlmRequest, LlmStreamEvent, ProviderProfile};
use sv_runtime::undo::{classify_workspace_changes, scan_workspace, WorkspaceSnapshot};
use sv_runtime::{
    storage::SessionStore, undo::UndoManager, AgentPeer, HandoffSpec, RuleRunOutput, RuleRunSpec, ToolDispatchRequest,
    ToolExecution,
};
use sv_types::*;
use tokio::sync::mpsc::{Sender, UnboundedReceiver};
use tokio::sync::watch;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ChannelPrivilege {
    PrivilegedStdio,
    ExternalIpc,
}

pub trait LlmPort: Send + Sync + 'static {
    fn stream_chat(
        &self,
        profile: ProviderProfile,
        request: LlmRequest,
        secret: BoundSecret,
        output: Sender<LlmStreamEvent>,
    ) -> impl Future<Output = Result<()>> + Send;
}

pub struct LiveLlmPort(pub LlmClient);
impl LlmPort for LiveLlmPort {
    async fn stream_chat(
        &self,
        profile: ProviderProfile,
        request: LlmRequest,
        secret: BoundSecret,
        output: Sender<LlmStreamEvent>,
    ) -> Result<()> {
        let mut stream = self.0.stream(&profile, &request, Some(&secret.key), Some(&secret.host)).await?;
        while let Some(event) = poll_fn(|cx| stream.as_mut().poll_next(cx)).await {
            output.send(event?).await.map_err(|_| NotFound)?;
        }
        Ok(())
    }
}

pub enum PeerControl {
    Cancel,
    Steer(String),
    Confirm(String, ConfirmDecision),
}

pub trait RuntimePort: Send + Sync + 'static {
    fn storage(&self) -> &SessionStore;
    fn snapshot(&self, root: &Path) -> impl Future<Output = Result<WorkspaceSnapshot>> + Send {
        let root = root.to_owned();
        async move { Ok(tokio::task::spawn_blocking(move || scan_workspace(&root)).await.map_err(|_| Invalid)??) }
    }
    fn path_facts(&self, target: &str, root: Option<&Path>, home: &Path) -> Result<PathFacts> {
        Ok(sv_runtime::path_facts::resolve_path_facts(target, root, home)?)
    }
    fn undo(&self, id: &str, turn: &str, root: &Path) -> Result<UndoReport> {
        Ok(UndoManager::new(self.storage().sessions_dir()).restore_turn(id, turn, root, false)?.report)
    }
    fn peers(&self) -> Vec<PeerInfo> {
        sv_runtime::discover_local_peers()
    }
    fn dispatch_tool(
        &self,
        request: ToolDispatchRequest<'_>,
        cancel: Option<watch::Receiver<bool>>,
        on_chunk: impl FnMut(&str) + Send,
    ) -> impl Future<Output = Result<ToolExecution>> + Send {
        async move { Ok(sv_runtime::dispatch_tool(request, cancel, on_chunk).await?) }
    }
    fn run_rule_command(
        &self,
        spec: RuleRunSpec<'_>,
        cancel: Option<watch::Receiver<bool>>,
    ) -> impl Future<Output = Result<RuleRunOutput>> + Send {
        async move { Ok(sv_runtime::run_static_rule_argv(spec, cancel).await?) }
    }
    fn delegate(
        &self,
        peer: PeerInfo,
        spec: HandoffSpec,
        control: UnboundedReceiver<PeerControl>,
        out: Sender<PeerEvent>,
    ) -> impl Future<Output = Result<()>> + Send;
}

// External changes have no verified postimage. They must not be attributed to a built-in edit.
pub(crate) async fn observe<T>(
    rt: &impl RuntimePort,
    root: &Path,
    source: FileChangeSource,
    changes: &mut Vec<FileChangeItem>,
    effect: impl Future<Output = Result<T>>,
) -> Result<T> {
    let before = rt.snapshot(root).await?;
    let result = effect.await;
    let after = rt.snapshot(root).await?;
    let paths = classify_workspace_changes(&before, &after, &[]).external_files;
    let change = |path| FileChangeItem { path, source, added: 0, removed: 0, diff_preview: None, reverted: None };
    changes.extend(paths.into_iter().map(change));
    result
}

pub struct LiveRuntimePort(pub SessionStore);
impl RuntimePort for LiveRuntimePort {
    fn storage(&self) -> &SessionStore {
        &self.0
    }
    async fn delegate(
        &self,
        peer: PeerInfo,
        spec: HandoffSpec,
        mut control: UnboundedReceiver<PeerControl>,
        out: Sender<PeerEvent>,
    ) -> Result<()> {
        let agent = match peer.driver {
            PeerDriver::Codex => AgentPeer::codex(peer.id),
            PeerDriver::Acp if peer.id == "dsh" => AgentPeer::acp(peer.id, vec!["--profile".into(), "acp".into()]),
            PeerDriver::Acp if peer.id == "gemini" => AgentPeer::acp(peer.id, vec!["--acp".into()]),
            PeerDriver::Acp => AgentPeer::acp(peer.id, vec!["acp".into()]),
        };
        // Before the handshake there is no remote turn to interrupt. Dropping startup reaps the child.
        let startup = agent.start(spec);
        tokio::pin!(startup);
        let mut queued = Vec::new();
        let mut handle = loop {
            tokio::select! {
                result = &mut startup => break result?,
                msg = control.recv() => match msg {
                    Some(PeerControl::Steer(text)) => queued.push(text),
                    _ => return Ok(()),
                }
            }
        };
        if peer.driver == PeerDriver::Codex {
            for text in queued {
                handle.steer(&text).await?;
            }
        }
        use PeerEvent::*;
        loop {
            let event = tokio::select! {
                biased;
                msg = control.recv() => match msg.unwrap_or(PeerControl::Cancel) {
                    PeerControl::Confirm(id, decision) => { handle.respond_confirm(&id, decision).await?; continue; }
                    PeerControl::Steer(text) => {
                        if peer.driver == PeerDriver::Codex { handle.steer(&text).await?; }
                        continue;
                    },
                    PeerControl::Cancel => { handle.cancel().await?; handle.next_event().await }
                },
                event = handle.next_event() => event,
            }
            .ok_or(NotFound)?;
            let terminal = matches!(event, Completed { .. } | Failed { .. } | Cancelled { .. });
            out.send(event).await.map_err(|_| NotFound)?;
            if terminal {
                return Ok(());
            }
        }
    }
}
