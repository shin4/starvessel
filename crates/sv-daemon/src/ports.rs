use crate::{keychain::BoundSecret, DaemonError::*, Result};
use std::future::{poll_fn, Future};
use std::path::Path;
use sv_llm::{LlmClient, LlmRequest, LlmStreamEvent, ProviderProfile};
use sv_runtime::undo::{classify_workspace_changes, scan_workspace, WorkspaceSnapshot};
use sv_runtime::{
    storage::SessionStore, undo::UndoManager, RuleRunOutput, RuleRunSpec, ToolDispatchRequest, ToolExecution,
};
use sv_types::*;
use tokio::sync::mpsc::Sender;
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
}

// External changes have no verified postimage. They must not be attributed to a built-in edit.
pub(crate) async fn observe<T>(
    rt: &impl RuntimePort,
    root: &Path,
    changes: &mut Vec<FileChangeItem>,
    effect: impl Future<Output = Result<T>>,
) -> Result<T> {
    let before = rt.snapshot(root).await?;
    let result = effect.await;
    let after = rt.snapshot(root).await?;
    let paths = classify_workspace_changes(&before, &after, &[]).external_files;
    let change = |path| FileChangeItem {
        path,
        source: FileChangeSource::ExternalExec,
        added: 0,
        removed: 0,
        diff_preview: None,
        reverted: None,
    };
    changes.extend(paths.into_iter().map(change));
    result
}

pub struct LiveRuntimePort(pub SessionStore);
impl RuntimePort for LiveRuntimePort {
    fn storage(&self) -> &SessionStore {
        &self.0
    }
}
