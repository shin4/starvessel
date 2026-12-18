use crate::{config::DaemonConfig, keychain::BoundSecret, DaemonError::*, Result};
use std::{
    future::{poll_fn, Future},
    path::Path,
};
use sv_llm::{LlmClient, LlmRequest, LlmStreamEvent, ProviderProfile};
use sv_runtime::undo::{classify_workspace_changes, scan_workspace, WorkspaceSnapshot};
use sv_runtime::{storage::SessionStore, tools::WorkspaceTools, undo::UndoManager, AgentPeer, HandoffSpec};
use sv_types::*;
use tokio::sync::mpsc::{Sender, UnboundedReceiver};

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
            if output.send(event?).await.is_err() {
                break;
            }
        }
        Ok(())
    }
}

pub struct ToolInvocation<'a> {
    pub root: &'a Path,
    pub session: &'a str,
    pub turn: &'a str,
    pub call: &'a ToolCallItem,
    pub approved: Option<&'a PathFacts>,
    pub secrets: Vec<String>,
    pub config: &'a DaemonConfig,
}

pub enum PeerControl {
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
    fn tool(&self, input: ToolInvocation<'_>) -> impl Future<Output = Result<(bool, String, Option<String>)>> + Send {
        async move {
            let call = input.call;
            let mut tools = WorkspaceTools::new(input.root, self.storage(), input.session, input.turn)?;
            if let Some(facts) = input.approved {
                tools = tools.with_confirmation(facts);
            }
            let arg = |key: &str| call.args[key].as_str().ok_or(Invalid);
            let output = match call.name.as_str() {
                "read" => tools.read(arg("path")?),
                "write" => tools.write(arg("path")?, arg("text")?),
                "edit" => tools.edit(arg("path")?, arg("old")?, arg("new")?),
                "find" => tools.find(arg("path")?, arg("glob")?),
                "grep" => tools.grep(arg("path")?, arg("pattern")?),
                "exec" => {
                    let mut spec = tools.exec_command(arg("command")?);
                    spec.byok_secrets = input.secrets;
                    spec.scrub_wildcard_secrets = input.config.scrub_wildcard_secrets;
                    spec.shell = input.config.shell_override.clone();
                    let out = sv_runtime::run_exec(spec, None, |_| {}).await?;
                    return Ok((out.exit_code == Some(0), out.text, out.blob));
                }
                _ => return Err(Invalid),
            }?;
            Ok((true, output.text, output.blob))
        }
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
    entry: &mut SessionEntry,
    effect: impl Future<Output = Result<T>>,
) -> Result<T> {
    let before = rt.snapshot(root).await?;
    let result = effect.await;
    let after = rt.snapshot(root).await?;
    let changes = classify_workspace_changes(&before, &after, &[]);
    entry.changes = Some(
        changes
            .external_files
            .into_iter()
            .map(|path| FileChangeItem { path, source, added: 0, removed: 0, diff_preview: None, reverted: None })
            .collect(),
    );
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
        let mut handle = agent.start(spec).await?;
        loop {
            tokio::select! {
                msg = control.recv() => match msg {
                    Some(PeerControl::Confirm(id, decision)) => handle.respond_confirm(&id, decision).await?,
                    Some(PeerControl::Steer(text)) => handle.steer(&text).await?,
                    None => break,
                },
                event = handle.next_event() => match event {
                    Some(event) => out.send(event).await.map_err(|_| NotFound)?,
                    None => break,
                }
            }
        }
        Ok(())
    }
}
