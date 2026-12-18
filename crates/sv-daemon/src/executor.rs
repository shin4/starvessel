use crate::{
    config::*,
    keychain::{KeychainStore, SecretBackend},
    ports::*,
    DaemonError::*,
    Result,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use sv_core::{
    rules::*,
    tree::{self, SessionTree},
};
use sv_runtime::HandoffSpec;
use sv_types::SessionEntryType as Kind;
use sv_types::*;
use tokio::{
    sync::{broadcast, mpsc, oneshot, watch},
    time::{Duration, Instant},
};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetScopeUpdate {
    pub workspace: Option<String>,
    pub blobs_dir: Option<String>,
}
#[derive(Debug, Default)]
pub struct DispatchReply {
    pub result: Value,
    pub asset_scope: Option<AssetScopeUpdate>,
    pub events: Vec<ServerEvent>,
    pub(crate) sequence: u64,
}

pub(crate) struct Activity(watch::Sender<usize>);
impl Drop for Activity {
    fn drop(&mut self) {
        self.0.send_modify(|n| *n -= 1);
    }
}
struct Run {
    cancel: watch::Sender<bool>,
    peer: Option<mpsc::UnboundedSender<PeerControl>>,
    again: bool,
    // Keep the assistant's tool results adjacent while a confirmation is outstanding.
    deferred: Option<Vec<SessionEntry>>,
    buffer: VecDeque<StreamDelta>,
}
type Approval = (Value, Option<PathFacts>);
struct Pending {
    req: ConfirmRequest,
    facts: Option<PathFacts>,
    resume: Option<oneshot::Sender<Approval>>,
}
struct State<B> {
    keys: KeychainStore<B>,
    config: DaemonConfig,
    global: Vec<Rule>,
    trusted: TrustedProjects,
    modes: HashMap<String, TrustMode>,
    runs: HashMap<String, Run>,
    pending: BTreeMap<String, Pending>,
    sequence: u64,
    events: broadcast::Sender<(u64, ServerEvent)>,
}

impl<B> State<B> {
    fn require_idle(&self, id: &str) -> Result<()> {
        if self.runs.contains_key(id) {
            return Err(Busy);
        }
        Ok(())
    }
    fn mode(&self, id: &str, root: Option<&str>) -> TrustMode {
        self.modes.get(id).copied().unwrap_or_else(|| self.config.trust_mode(root))
    }
    fn emit(&mut self, event: ServerEvent) {
        self.sequence += 1;
        let _ = self.events.send((self.sequence, event));
    }
    fn confirm(&mut self, p: Pending) {
        let req = p.req.clone();
        self.pending.insert(req.id.clone(), p);
        self.emit(ServerEvent::ConfirmNeeded { session_id: req.session_id.clone(), req });
    }
    fn delta(&mut self, id: &str, d: StreamDelta) {
        if matches!(d, StreamDelta::TextDelta { .. } | StreamDelta::ThoughtDelta { .. }) {
            if let Some(run) = self.runs.get_mut(id) {
                if run.buffer.len() == 256 {
                    run.buffer.pop_front();
                }
                run.buffer.push_back(d.clone());
            }
        }
        self.emit(delta(id, d));
    }
}

fn delta(id: &str, delta: StreamDelta) -> ServerEvent {
    ServerEvent::Delta { session_id: id.into(), delta }
}
fn entry_added(entry: SessionEntry) -> StreamDelta {
    StreamDelta::EntryAdded { entry: Box::new(entry) }
}
fn new_entry(kind: Kind, parent: Option<&str>) -> SessionEntry {
    serde_json::from_value(json!({"id":tree::format_entry_id(rand::random()),"parent":parent,
        "type":kind,"ts":SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()}))
    .unwrap()
}
fn leaf(tree: &SessionTree) -> Result<&str> {
    tree.leaf_ids().last().copied().ok_or(NotFound)
}

fn history(tree: &SessionTree, active: bool) -> Result<Vec<SessionEntry>> {
    let id = leaf(tree)?;
    // Pending calls are still live. Only recovery projects an interrupted placeholder.
    if active {
        let entries = tree.lineage_to(id).map_err(|_| Invalid)?;
        return Ok(entries.into_iter().cloned().collect());
    }
    Ok(tree.project_lineage(id).map_err(|_| Invalid)?.entries)
}
fn root(tree: &SessionTree) -> Option<&str> {
    let path = tree.get(tree.root_id()?)?.workspace.as_deref()?;
    // Never follow an old workspace path that was replaced by a symlink.
    let dir = Path::new(path);
    (dir.is_dir() && dir.canonicalize().ok()? == dir).then_some(path)
}
fn workspace(tree: &SessionTree) -> Result<&Path> {
    root(tree).map(Path::new).ok_or(Invalid)
}

pub struct EffectExecutor<L, R, B> {
    home: PathBuf,
    llm: L,
    rt: R,
    state: Mutex<State<B>>,
    pub(crate) activity: watch::Sender<usize>,
}

impl<L: LlmPort, R: RuntimePort, B: SecretBackend> EffectExecutor<L, R, B> {
    pub fn new(home: &Path, llm: L, rt: R, backend: B) -> Result<Arc<Self>> {
        fs::create_dir_all(home)?;
        let state = State {
            keys: KeychainStore::new(home, backend),
            config: DaemonConfig::load(home)?,
            global: RuleLoader::global(home)?,
            trusted: TrustedProjects::load(home)?,
            modes: HashMap::new(),
            runs: HashMap::new(),
            pending: BTreeMap::new(),
            sequence: 0,
            events: broadcast::channel(512).0,
        };
        Ok(Arc::new(Self {
            home: home.canonicalize()?,
            llm,
            rt,
            state: Mutex::new(state),
            activity: watch::channel(0).0,
        }))
    }
    pub fn events(&self) -> broadcast::Receiver<(u64, ServerEvent)> {
        self.state.lock().unwrap().events.subscribe()
    }
    pub(crate) fn active(&self) -> Activity {
        self.activity.send_modify(|n| *n += 1);
        Activity(self.activity.clone())
    }
    fn path(&self, id: &str) -> PathBuf {
        self.rt.storage().sessions_dir().join(format!("{id}.jsonl"))
    }
    fn load(&self, id: &str) -> Result<SessionTree> {
        if id.is_empty()
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || !self.path(id).symlink_metadata().is_ok_and(|m| m.is_file())
        {
            return Err(NotFound);
        }
        self.rt.storage().heal_truncated_tail(id)?;
        let report = tree::parse_jsonl(&fs::read_to_string(self.path(id))?);
        if report.fatal_error.is_some() {
            return Err(Invalid);
        }
        Ok(report.tree)
    }
    fn append(&self, s: &mut State<B>, id: &str, mut e: SessionEntry) -> Result<()> {
        if e.parent.is_none() && e.entry_type != SessionEntryType::SessionMeta {
            if matches!(e.entry_type, Kind::Steer | Kind::FollowUp | Kind::Notes) {
                if let Some(queue) = s.runs.get_mut(id).and_then(|run| run.deferred.as_mut()) {
                    queue.push(e);
                    return Ok(());
                }
            }
            e.parent = Some(leaf(&self.load(id)?)?.into());
        }
        self.rt.storage().append_entry_line(id, &serde_json::to_string(&e)?)?;
        s.delta(id, entry_added(e));
        Ok(())
    }
    fn scope(&self, id: &str, workspace: Option<String>) -> Result<AssetScopeUpdate> {
        let dir = self.path(id).with_extension("blobs");
        fs::create_dir_all(&dir)?;
        let dir = dir.canonicalize()?;
        if dir != self.home.join("sessions").join(format!("{id}.blobs")) {
            return Err(PermissionDenied);
        }
        Ok(AssetScopeUpdate { workspace, blobs_dir: Some(dir.to_string_lossy().into()) })
    }

    pub async fn dispatch(self: &Arc<Self>, channel: ChannelPrivilege, command: Command) -> Result<DispatchReply> {
        if channel == ChannelPrivilege::ExternalIpc && !command.is_allowed_on_external_ipc() {
            return Err(PermissionDenied);
        }
        let this = self.clone();
        tokio::task::spawn_blocking(move || this.apply(command)).await.map_err(|_| Invalid)?
    }
    fn apply(self: &Arc<Self>, command: Command) -> Result<DispatchReply> {
        use Command::*;
        let s = &mut *self.state.lock().unwrap();
        let store = self.rt.storage();
        let mut reply = DispatchReply::default();
        match command {
            Hello { proto_version, .. } => {
                if proto_version != PROTO_VERSION {
                    return Err(ProtocolMismatch);
                }
                reply.result = json!(HelloHandshake { proto_version, build_id: env!("CARGO_PKG_VERSION").into() });
            }
            ListSessions => {
                let mut rows = store.load_or_refresh_index()?;
                for row in &mut rows {
                    row.trust_mode = s.mode(&row.id, row.workspace.as_deref());
                    row.active = Some(s.runs.contains_key(&row.id));
                    row.needs_attention = Some(s.pending.values().any(|p| p.req.session_id == row.id));
                }
                reply.result = json!(rows);
            }
            CreateSession { workspace } => {
                let workspace = workspace
                    .map(|w| {
                        let path = fs::canonicalize(w)?;
                        if !path.is_dir() {
                            return Err(Invalid);
                        }
                        Ok(path.to_str().ok_or(Invalid)?.to_owned())
                    })
                    .transpose()?;
                let id = format!("{:08x}", rand::random::<u32>());
                let mut e = new_entry(Kind::SessionMeta, None);
                e.v = Some(1);
                e.workspace = workspace.clone();
                e.title = Some("新会话".into());
                e.model = Some(s.config.active_model.clone());
                reply.asset_scope = Some(self.scope(&id, workspace.clone())?);
                fs::File::create_new(self.path(&id))?;
                self.append(s, &id, e)?;
                let mut row = store.load_or_refresh_index()?.into_iter().find(|r| r.id == id).ok_or(NotFound)?;
                row.trust_mode = s.mode(&id, workspace.as_deref());
                reply.result = json!(row);
            }
            OpenSession { session_id: id } => {
                let tree = self.load(&id)?;
                reply.asset_scope = Some(self.scope(&id, root(&tree).map(str::to_owned))?);
                reply.result = json!(history(&tree, s.runs.contains_key(&id))?);
            }
            ForkSession { session_id: id, from_entry_id } => {
                s.require_idle(&id)?;
                let branch = self.load(&id)?.fork_from(&from_entry_id).map_err(|_| NotFound)?;
                let mut e = new_entry(Kind::Notes, Some(&branch.parent_id));
                e.branch_label = Some("对话已分叉，磁盘文件保持原样".into());
                reply.result = json!(e);
                self.append(s, &id, e)?;
            }
            UndoTurn { session_id: id, turn_entry_id: turn } => {
                s.require_idle(&id)?;
                let tree = self.load(&id)?;
                tree.get(&turn).ok_or(NotFound)?;
                let mut report = self.rt.undo(&id, &turn, workspace(&tree)?)?;
                let entries = history(&tree, false)?;
                let changes = entries
                    .iter()
                    .skip_while(|e| e.id != turn)
                    .skip(1)
                    .take_while(|e| matches!(e.entry_type, Kind::Assistant | Kind::ToolResult))
                    .flat_map(|e| e.changes.iter().flatten());
                report
                    .skipped_external
                    .extend(changes.filter(|c| c.source != FileChangeSource::StarVessel).map(|c| c.path.clone()));
                report.skipped_external.sort();
                report.skipped_external.dedup();
                reply.result = json!(report);
            }
            SearchSessions { query } => reply.result = json!(store.search_sessions(&query, 200)?),
            DeleteSession { session_id: id } => {
                s.require_idle(&id)?;
                self.load(&id)?;
                fs::remove_file(self.path(&id))?;
                s.modes.remove(&id);
                s.pending.retain(|_, p| p.req.session_id != id);
                reply.asset_scope = Some(AssetScopeUpdate::default());
            }
            SendMessage { session_id: id, text, attachments } => {
                s.require_idle(&id)?;
                let mut entries = history(&self.load(&id)?, false)?;
                let mut e = new_entry(Kind::User, None);
                e.text = Some(text);
                e.items = attachments;
                entries.push(e.clone());
                let job = self.prepare(s, &entries)?;
                self.append(s, &id, e)?;
                self.start(s, id, job);
            }
            Steer { session_id: id, text } => {
                let mut e = new_entry(Kind::Steer, None);
                e.text = Some(text.clone());
                self.append(s, &id, e)?;
                if let Some(run) = s.runs.get_mut(&id) {
                    if let Some(tx) = &run.peer {
                        tx.send(PeerControl::Steer(text)).map_err(|_| NotFound)?;
                    } else {
                        run.again = true;
                    }
                }
            }
            FollowUp { session_id: id, text } => {
                let mut e = new_entry(Kind::FollowUp, None);
                e.text = Some(text);
                self.append(s, &id, e)?;
                if let Some(run) = s.runs.get_mut(&id) {
                    run.again = true;
                }
            }
            SetNotes { session_id: id, notes } => {
                let mut e = new_entry(Kind::Notes, None);
                e.items = Some(notes);
                self.append(s, &id, e)?;
            }
            CancelRun { session_id: id } => {
                if let Some(run) = s.runs.get(&id) {
                    run.cancel.send_replace(true);
                }
                s.pending.retain(|_, p| p.req.session_id != id);
            }
            ResolveConfirm { id, decision } => self.resolve(s, &id, decision)?,
            SetTrustMode { session_id: id, mode, scope } => {
                let tree = self.load(&id)?;
                if scope == TrustScope::Workspace {
                    let mut config = s.config.clone();
                    config.trust_modes.insert(root(&tree).ok_or(Invalid)?.into(), mode);
                    config.save(&self.home)?;
                    s.config = config;
                    s.modes.remove(&id);
                } else {
                    s.modes.insert(id, mode);
                }
            }
            Subscribe { session_id: id, after_entry_id: after } => {
                let entries = history(&self.load(&id)?, s.runs.contains_key(&id))?;
                let start = entries.iter().position(|e| Some(&e.id) == after.as_ref()).map_or(0, |i| i + 1);
                reply.events.extend(entries.into_iter().skip(start).map(|e| delta(&id, entry_added(e))));
                if let Some(run) = s.runs.get(&id) {
                    reply.events.extend(run.buffer.iter().cloned().map(|d| delta(&id, d)));
                }
                for p in s.pending.values().filter(|p| p.req.session_id == id) {
                    reply.events.push(ServerEvent::ConfirmNeeded { session_id: id.clone(), req: p.req.clone() });
                }
            }
            Unsubscribe { .. } => {} // Per-connection filter in ipc.
            ListRules => reply.result = json!(s.global),
            SaveRule { rule } => {
                save_global_rule(&self.home, &rule)?;
                // Do not implicitly approve unrelated edits to other global rules.
                s.global.retain(|existing| existing.id != rule.id);
                s.global.push(rule);
            }
            ListPeers => reply.result = json!(self.rt.peers()),
            DelegatePeer { session_id: id, peer_id, task } => {
                s.require_idle(&id)?;
                let peer = self.rt.peers().into_iter().find(|p| p.id == peer_id && p.available).ok_or(NotFound)?;
                let mut e = new_entry(Kind::User, None);
                e.text = Some(task.clone());
                let spec = HandoffSpec {
                    session_id: id.clone(),
                    turn_id: e.id.clone(),
                    workspace_root: workspace(&self.load(&id)?)?.into(),
                    handoff_summary: task.clone(),
                    task,
                    byok_secrets: s.keys.loaded_secrets(),
                    scrub_wildcard_secrets: s.config.scrub_wildcard_secrets,
                    undo_sessions_dir: Some(store.sessions_dir()),
                };
                self.append(s, &id, e)?;
                self.start(s, id, Job::Peer(peer, Box::new(spec)));
            }
            KeychainStatus { provider } => reply.result = json!(s.keys.status(&provider)?),
            KeychainSet { provider, api_key, allowed_host } => s.keys.set(&provider, &api_key, &allowed_host)?,
            KeychainDelete { provider } => s.keys.delete(&provider)?,
        }
        reply.sequence = s.sequence;
        Ok(reply)
    }

    pub fn evaluate_and_gate_tool(
        &self,
        id: &str,
        tool: &str,
        target: &str,
        args_json: &str,
    ) -> Result<PolicyDecision> {
        self.gate(&mut self.state.lock().unwrap(), id, tool, target, args_json, None)
    }
    fn gate(
        &self,
        s: &mut State<B>,
        id: &str,
        tool: &str,
        target: &str,
        args: &str,
        resume: Option<oneshot::Sender<Approval>>,
    ) -> Result<PolicyDecision> {
        let tree = self.load(id)?;
        let root = root(&tree);
        let mode = s.mode(id, root);
        let state = root.and_then(|r| s.trusted.0.get(r)).map(|p| &p.0);
        let project = root.map(|r| RuleLoader::project(s.global.clone(), Path::new(r), state)).transpose()?;
        let exec = tool == "exec";
        let facts = (!exec).then(|| self.rt.path_facts(target, root.map(Path::new), &self.home)).transpose()?;
        let decision = evaluate_tool_call(&ToolEvalContext {
            tool_name: tool,
            command: exec.then_some(target),
            path_facts: facts.as_ref(),
            trust_mode: mode,
            has_workspace: root.is_some(),
            rules: project.as_ref().map_or(&s.global, |p| &p.rules),
            trusted_project: state,
            project_hash: project.as_ref().map(|p| p.workspace_rules_sha256.as_str()),
            ..Default::default()
        });
        match decision {
            PolicyDecision::Ask { reason, is_config_write, is_high_impact, can_upgrade_to_workspace } => {
                let req = ConfirmRequest {
                    id: format!("{:016x}", rand::random::<u64>()),
                    session_id: id.into(),
                    tool_name: tool.into(),
                    title: "确认本次操作".into(),
                    command_or_path: target.into(),
                    args_json: args.into(),
                    trust_mode: mode,
                    reason: reason.into(),
                    is_high_impact: Some(is_high_impact),
                    is_config_write: Some(is_config_write),
                    can_upgrade_to_workspace: Some(can_upgrade_to_workspace),
                };
                s.confirm(Pending { req, facts, resume });
            }
            PolicyDecision::Allow => {
                if let Some(tx) = resume {
                    let _ = tx.send((serde_json::from_str(args)?, None));
                }
            }
            _ => {}
        }
        Ok(decision)
    }
    fn resolve(&self, s: &mut State<B>, id: &str, decision: ConfirmDecision) -> Result<()> {
        let pending = s.pending.get(id).ok_or(NotFound)?;
        let sid = pending.req.session_id.clone();
        if let Some(tx) = s.runs.get(&sid).and_then(|r| r.peer.as_ref()) {
            if matches!(decision, ConfirmDecision::EditAndApprove { .. }) {
                return Err(Invalid);
            }
            tx.send(PeerControl::Confirm(id.into(), decision)).map_err(|_| NotFound)?;
            s.pending.remove(id);
            return Ok(());
        }
        if let ConfirmDecision::EditAndApprove { edited_args_json } = decision {
            let args: Value = serde_json::from_str(&edited_args_json)?;
            let path = target(&pending.req.tool_name, &args)?;
            let Pending { req, resume, .. } = s.pending.remove(id).ok_or(NotFound)?;
            self.gate(s, &sid, &req.tool_name, path, &edited_args_json, resume)?;
            return Ok(());
        }
        let Pending { req, facts, resume } = s.pending.remove(id).ok_or(NotFound)?;
        match decision {
            ConfirmDecision::Approve { upgrade_trust_mode } => {
                if req.can_upgrade_to_workspace == Some(true) && upgrade_trust_mode == Some(TrustMode::Workspace) {
                    s.modes.insert(sid, TrustMode::Workspace);
                }
                if let Some(tx) = resume {
                    let _ = tx.send((serde_json::from_str(&req.args_json)?, facts));
                }
            }
            ConfirmDecision::Cancel => {
                if let Some(run) = s.runs.get(&sid) {
                    run.cancel.send_replace(true);
                }
            }
            ConfirmDecision::Skip { .. } | ConfirmDecision::EditAndApprove { .. } => {}
        }
        Ok(())
    }
}

fn target<'a>(tool: &str, args: &'a Value) -> Result<&'a str> {
    args[if tool == "exec" { "command" } else { "path" }].as_str().filter(|v| !v.trim().is_empty()).ok_or(Invalid)
}

mod runs;
use runs::Job;
