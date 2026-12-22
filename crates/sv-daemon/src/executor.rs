use crate::keychain::{KeychainStore, SecretBackend};
use crate::{config::*, ports::*, DaemonError::*, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use sv_core::{
    loop_fsm::LoopInput as Input,
    rules::*,
    tree::{self, SessionTree},
};

use sv_types::SessionEntryType as Kind;
use sv_types::*;
use tokio::{
    sync::{broadcast, mpsc, watch},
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
    workspace: Option<String>,
    cancel: watch::Sender<bool>,
    input: mpsc::UnboundedSender<Input>,
    // Receipts are off-chain until the kernel consumes them.
    queued: VecDeque<SessionEntry>,
    peer: Option<PeerTrackUpdate>,
    peer_target: Option<ModelTarget>,
    // Only note edits may need to wait for a tool pair.
    deferred: Vec<SessionEntry>,
    outstanding: usize,
    tail: String,
    buffer: VecDeque<StreamDelta>,
}
struct Pending {
    req: ConfirmRequest,
    internal: Option<String>,
    peer: bool,
}
struct SessionRules {
    rules: Vec<Rule>,
    project_hash: Option<String>,
    trusted_project: Option<TrustedProjectState>,
}
struct State<B> {
    keys: KeychainStore<B>,
    config: DaemonConfig,
    global: Vec<Rule>,
    trusted: TrustedProjects,
    modes: HashMap<String, TrustMode>,
    runs: HashMap<String, Run>,
    snapshots: HashMap<String, ContextSnapshot>,
    pending: BTreeMap<String, Pending>,
    sequence: u64,
    events: broadcast::Sender<(u64, ServerEvent)>,
}

impl<B> State<B> {
    fn require_idle(&self, id: &str) -> Result<()> {
        (!self.runs.contains_key(id)).then_some(()).ok_or(Busy)
    }
    fn mode(&self, id: &str, root: Option<&str>) -> TrustMode {
        self.modes.get(id).copied().unwrap_or_else(|| self.config.trust_mode(root))
    }
    fn rules_for(&self, root: Option<&str>, global: &[Rule]) -> Result<SessionRules> {
        let Some(dir) = root else {
            return Ok(SessionRules { rules: global.to_vec(), project_hash: None, trusted_project: None });
        };
        let trusted_project = self.trusted.0.get(dir).map(|ProjectTrust(t)| TrustedProjectState {
            workspace_sha256: t.workspace_sha256.clone(),
            confirmed_run_rule_hashes: t.confirmed_run_rule_hashes.clone(),
        });
        let project = RuleLoader::project(global.to_vec(), Path::new(dir), trusted_project.as_ref())?;
        Ok(SessionRules { rules: project.rules, project_hash: Some(project.workspace_rules_sha256), trusted_project })
    }
    fn emit(&mut self, event: ServerEvent) {
        self.sequence += 1;
        let _ = self.events.send((self.sequence, event));
    }
    fn forward(&self, id: &str, input: Input) -> Result<()> {
        if let Some(run) = self.runs.get(id) {
            if matches!(input, Input::Cancel) {
                run.cancel.send_replace(true);
            }
            run.input.send(input).map_err(|_| NotFound)?;
        }
        Ok(())
    }
    fn confirm(&mut self, mut req: ConfirmRequest, peer: bool) {
        // Kernel IDs are local to a turn. A stale decision must never authorize a new request.
        let internal = (!req.id.is_empty()).then(|| std::mem::take(&mut req.id));
        req.id = format!("{:016x}", rand::random::<u64>());
        self.pending.insert(req.id.clone(), Pending { req: req.clone(), internal, peer });
        self.emit(ServerEvent::ConfirmNeeded { session_id: req.session_id.clone(), req });
    }
    fn delta(&mut self, id: &str, d: StreamDelta) {
        let buffer = &mut self.runs.get_mut(id).unwrap().buffer;
        if matches!(d, StreamDelta::StreamDone { .. }) {
            buffer.clear();
        } else {
            if buffer.len() == 256 {
                buffer.pop_front();
            }
            buffer.push_back(d.clone());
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
fn timestamp() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}
fn new_entry(kind: Kind, parent: Option<&str>) -> SessionEntry {
    serde_json::from_value(json!({"id":tree::format_entry_id(rand::random()),"parent":parent,
        "type":kind,"ts":timestamp()}))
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
    verified_root(tree.get(tree.root_id()?)?.workspace.as_deref()?)
}
fn verified_root(path: &str) -> Option<&str> {
    // Never follow an old workspace path that was replaced by a symlink.
    let dir = Path::new(path);
    (dir.is_dir() && dir.canonicalize().ok()? == dir).then_some(path)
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
        Self::with_config(home, llm, rt, backend, DaemonConfig::load(home)?)
    }
    pub fn with_config(home: &Path, llm: L, rt: R, backend: B, config: DaemonConfig) -> Result<Arc<Self>> {
        fs::create_dir_all(home)?;
        let state = State {
            keys: KeychainStore::new(home, backend),
            config,
            global: RuleLoader::global(home)?,
            trusted: TrustedProjects::load(home)?,
            modes: HashMap::new(),
            runs: HashMap::new(),
            snapshots: HashMap::new(),
            pending: BTreeMap::new(),
            sequence: 0,
            events: broadcast::channel(512).0,
        };
        let (home, state, activity) = (home.canonicalize()?, Mutex::new(state), watch::channel(0).0);
        Ok(Arc::new(Self { home, llm, rt, state, activity }))
    }
    pub fn events(&self) -> broadcast::Receiver<(u64, ServerEvent)> {
        self.state.lock().unwrap().events.subscribe()
    }
    pub(crate) fn active(&self) -> Activity {
        self.activity.send_modify(|n| *n += 1);
        Activity(self.activity.clone())
    }
    fn providers(&self) -> Result<sv_llm::ProvidersConfig> {
        let file = self.home.join("providers.toml");
        Ok(if file.try_exists()? { sv_llm::ProvidersConfig::load(file)? } else { Default::default() })
    }
    fn target(&self, s: &State<B>, id: &str) -> Result<ModelTarget> {
        Ok(self.rt.storage().session_model(id)?.unwrap_or_else(|| s.config.default_target()))
    }
    fn path(&self, id: &str) -> PathBuf {
        self.rt.storage().sessions_dir().join(format!("{id}.jsonl"))
    }
    fn require_session(&self, id: &str) -> Result<()> {
        if id.is_empty()
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || !self.path(id).symlink_metadata().is_ok_and(|m| m.is_file())
        {
            return Err(NotFound);
        }
        Ok(())
    }
    fn load(&self, id: &str) -> Result<SessionTree> {
        Ok(self.report(id)?.tree)
    }
    fn report(&self, id: &str) -> Result<tree::ParseReport> {
        self.require_session(id)?;
        self.rt.storage().heal_truncated_tail(id)?;
        let report = tree::parse_jsonl(&fs::read_to_string(self.path(id))?);
        if report.fatal_error.is_some() {
            return Err(Invalid);
        }
        Ok(report)
    }
    // Unconsumed receipts survive a crash as recoverable text, never as model input.
    fn visible(&self, s: &State<B>, id: &str) -> Result<(SessionTree, Vec<SessionEntry>)> {
        let report = self.report(id)?;
        let run = s.runs.get(id);
        let mut entries = history(&report.tree, run.is_some())?;
        let mut seen: HashSet<_> = report.tree.consumed_inputs().cloned().collect();
        if let Some(run) = run {
            seen.extend(run.queued.iter().map(|q| q.id.clone()));
        }
        let cancelled: HashSet<_> = report.meta_entries.iter().filter_map(|m| m.input_id.clone()).collect();
        let branch: HashSet<_> = entries.iter().map(|e| e.id.clone()).collect();
        for mut m in report.meta_entries {
            if m.queued_kind.is_some() && !seen.contains(&m.id) && m.parent.as_ref().is_some_and(|p| branch.contains(p))
            {
                m.interrupted = Some(!cancelled.contains(&m.id));
                entries.push(m);
            }
        }
        Ok((report.tree, entries))
    }
    fn metadata(&self, id: &str, m: &SessionEntry) -> Result<()> {
        self.rt.storage().append_entry_line(id, &serde_json::to_string(m)?)?;
        Ok(())
    }
    fn append(&self, s: &mut State<B>, id: &str, mut e: SessionEntry) -> Result<()> {
        if let Some(run) = s.runs.get_mut(id) {
            if run.outstanding > 0 && e.entry_type == Kind::Notes {
                run.deferred.push(e);
                return Ok(());
            }
            e.parent = Some(run.tail.clone());
        } else if e.parent.is_none() && e.entry_type != Kind::SessionMeta {
            e.parent = Some(leaf(&self.load(id)?)?.into());
        }
        self.rt.storage().append_entry_line(id, &serde_json::to_string(&e)?)?;
        if let Some(run) = s.runs.get_mut(id).filter(|_| e.entry_type != Kind::Meta) {
            run.tail = e.id.clone();
        }
        s.emit(delta(id, entry_added(e)));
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
                    // The index describes history. The desktop needs the next request's destination.
                    match self.target(s, &row.id) {
                        Ok(target) => {
                            row.provider = Some(target.provider);
                            row.model = target.model;
                        }
                        // One unreadable override must not hide other sessions or silently redirect requests.
                        Err(_) => {
                            row.provider = None;
                            row.model.clear();
                        }
                    }
                    row.trust_mode = s.mode(&row.id, row.workspace.as_deref());
                    row.active = Some(s.runs.contains_key(&row.id));
                    row.needs_attention = Some(s.pending.values().any(|p| p.req.session_id == row.id));
                }
                reply.result = json!(rows);
            }
            CreateSession { workspace } => {
                let path = workspace.map(fs::canonicalize).transpose()?;
                let dir = |p: &Path| p.to_str().filter(|_| p.is_dir()).map(str::to_owned).ok_or(Invalid);
                let workspace = path.as_deref().map(dir).transpose()?;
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
                row.provider = Some(s.config.active_provider.clone());
                row.trust_mode = s.mode(&id, workspace.as_deref());
                reply.result = json!(row);
            }
            OpenSession { session_id: id } => {
                let (tree, entries) = self.visible(s, &id)?;
                reply.asset_scope = Some(self.scope(&id, root(&tree).map(str::to_owned))?);
                reply.result = json!(entries);
            }
            ForkSession { session_id: id, from_entry_id } => {
                s.require_idle(&id)?;
                let branch = self.load(&id)?.fork_from(&from_entry_id).map_err(|_| NotFound)?;
                s.snapshots.remove(&id);
                let mut e = new_entry(Kind::Notes, Some(&branch.parent_id));
                e.branch_label = Some("对话已分叉，磁盘文件保持原样".into());
                reply.result = json!(e);
                self.append(s, &id, e)?;
            }
            UndoTurn { session_id: id, turn_entry_id: turn } => {
                s.require_idle(&id)?;
                let tree = self.load(&id)?;
                tree.get(&turn).ok_or(NotFound)?;
                let mut report = self.rt.undo(&id, &turn, Path::new(root(&tree).ok_or(Invalid)?))?;
                let entries = history(&tree, false)?;
                let tail = entries.iter().skip_while(|e| e.id != turn).skip(1);
                let changes = tail.take_while(|e| e.entry_type != Kind::User).flat_map(|e| e.changes.iter().flatten());
                let external = changes.filter(|c| c.source != FileChangeSource::StarVessel);
                report.skipped_external.extend(external.map(|c| c.path.clone()));
                report.skipped_external.sort();
                report.skipped_external.dedup();
                reply.result = json!(report);
            }
            SearchSessions { query } => reply.result = json!(store.search_sessions(&query, 200)?),
            DeleteSession { session_id: id } => {
                s.require_idle(&id)?;
                self.require_session(&id)?;
                store.delete_session(&id)?;
                s.modes.remove(&id);
                s.snapshots.remove(&id);
                s.pending.retain(|_, p| p.req.session_id != id);
                reply.asset_scope = Some(AssetScopeUpdate::default());
            }
            ListModelOptions => {
                let providers = self
                    .providers()?
                    .providers
                    .into_iter()
                    .map(|(id, p)| {
                        let host = sv_llm::validate_host_binding(&p.base_url, None)
                            .map(|url| url.authority().to_owned())
                            .unwrap_or_default();
                        ModelProvider { id, host, wire: p.wire }
                    })
                    .collect();
                reply.result = json!(ModelOptions { default: s.config.default_target(), providers });
            }
            SetSessionModel { session_id: id, target } => {
                self.require_session(&id)?;
                s.require_idle(&id)?;
                let next = target.clone().unwrap_or_else(|| s.config.default_target());
                self.credentials(s, &next)?;
                store.set_session_model(&id, target.as_ref())?;
                reply.result = json!(next);
            }
            SendMessage { session_id, text, attachments, expected } => {
                self.start(s, session_id, text, attachments, None, expected)?;
            }
            Steer { ref session_id, ref text } | FollowUp { ref session_id, ref text } => {
                let (kind, cmd) = match command {
                    Steer { .. } => (Kind::Steer, Input::Steer(text.clone())),
                    _ => (Kind::FollowUp, Input::FollowUp(text.clone())),
                };
                let mut receipt = new_entry(Kind::Meta, None);
                receipt.text = Some(text.clone());
                receipt.queued_kind = Some(kind);
                if let Some(run) = s.runs.get_mut(session_id) {
                    receipt.parent = Some(run.tail.clone());
                    self.metadata(session_id, &receipt)?;
                    run.queued.push_back(receipt);
                    run.input.send(cmd).map_err(|_| NotFound)?;
                } else {
                    // An input racing completion stays recoverable, but cannot start another run.
                    receipt.interrupted = Some(true);
                    self.append(s, session_id, receipt)?;
                }
            }
            SetNotes { session_id: id, notes } => {
                let mut e = new_entry(Kind::Notes, None);
                e.items = Some(notes.clone());
                self.append(s, &id, e)?;
                s.forward(&id, Input::UpdateNotes(notes))?;
            }
            CancelRun { session_id: id } => {
                s.forward(&id, Input::Cancel)?;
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
                    s.modes.insert(id.clone(), mode);
                }
                s.forward(&id, Input::SetTrustMode(mode))?;
            }
            Subscribe { session_id: id, after_entry_id: after } => {
                let (_, entries) = self.visible(s, &id)?;
                let start = entries.iter().position(|e| Some(&e.id) == after.as_ref()).map_or(0, |i| i + 1);
                reply.events.extend(entries.into_iter().skip(start).map(|e| delta(&id, entry_added(e))));
                if let Some(run) = s.runs.get(&id) {
                    if let Some(update) = &run.peer {
                        reply.events.push(ServerEvent::PeerTrack { session_id: id.clone(), update: update.clone() });
                    }
                    reply.events.extend(run.buffer.iter().cloned().map(|d| delta(&id, d)));
                }
                for p in s.pending.values().filter(|p| p.req.session_id == id) {
                    reply.events.push(ServerEvent::ConfirmNeeded { session_id: id.clone(), req: p.req.clone() });
                }
            }
            Unsubscribe { .. } => {} // Per-connection filter in ipc.
            ListRules => reply.result = json!(s.global),
            SaveRule { rule } => {
                // Do not implicitly approve unrelated edits to other global rules.
                let mut global = s.global.clone();
                global.retain(|existing| existing.id != rule.id);
                global.push(rule.clone());
                // Prepare every workspace before committing so a read error cannot leave a partial update.
                let mut updates = Vec::with_capacity(s.runs.len());
                for run in s.runs.values() {
                    let root = run.workspace.as_deref().and_then(verified_root);
                    let SessionRules { rules, project_hash, trusted_project } = s.rules_for(root, &global)?;
                    updates.push((&run.input, Input::UpdateRules { rules, project_hash, trusted_project }));
                }
                save_global_rule(&self.home, &rule)?;
                s.global = global;
                for (input, update) in updates {
                    // A closed receiver means the run already finished and is waiting for the state lock.
                    let _ = input.send(update);
                }
            }
            ListPeers => reply.result = json!(self.rt.peers()),
            DelegatePeer { session_id: id, peer_id, task } => {
                let peer = self.rt.peers().into_iter().find(|p| p.id == peer_id && p.available).ok_or(NotFound)?;
                self.start(s, id, task, None, Some(peer), None)?;
            }
            KeychainStatus { provider } => reply.result = json!(s.keys.status(&provider)?),
            KeychainSet { provider, api_key, allowed_host } => s.keys.set(&provider, &api_key, &allowed_host)?,
            KeychainDelete { provider } => s.keys.delete(&provider)?,
        }
        reply.sequence = s.sequence;
        Ok(reply)
    }

    pub fn evaluate_and_gate_tool(&self, id: &str, tool: &str, target: &str, args: &str) -> Result<PolicyDecision> {
        self.gate(&mut self.state.lock().unwrap(), id, tool, target, args)
    }
    fn gate(&self, s: &mut State<B>, id: &str, tool: &str, target: &str, args: &str) -> Result<PolicyDecision> {
        let tree = self.load(id)?;
        let root = root(&tree);
        let mode = s.mode(id, root);
        let SessionRules { rules, project_hash, trusted_project } = s.rules_for(root, &s.global)?;
        let exec = tool == "exec";
        let facts = (!exec).then(|| self.rt.path_facts(target, root.map(Path::new), &self.home)).transpose()?;
        let decision = evaluate_tool_call(&ToolEvalContext {
            tool_name: tool,
            command: exec.then_some(target),
            path_facts: facts.as_ref(),
            trust_mode: mode,
            has_workspace: root.is_some(),
            rules: &rules,
            trusted_project: trusted_project.as_ref(),
            project_hash: project_hash.as_deref(),
            ..Default::default()
        });
        if let PolicyDecision::Ask { reason, is_config_write, is_high_impact, can_upgrade_to_workspace } = decision {
            let req = ConfirmRequest {
                id: String::new(),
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
            s.confirm(req, false);
        }
        Ok(decision)
    }
    fn resolve(&self, s: &mut State<B>, id: &str, decision: ConfirmDecision) -> Result<()> {
        let Pending { req, internal, peer } = s.pending.get(id).ok_or(NotFound)?;
        let sid = req.session_id.clone();
        let mut updated_path_facts = None;
        if let ConfirmDecision::EditAndApprove { ref edited_args_json } = decision {
            if *peer || req.tool_name == "rule" {
                return Err(Invalid);
            }
            let args: Value = serde_json::from_str(edited_args_json)?;
            let args = args.as_object().ok_or(Invalid)?;
            let tool = req.tool_name.clone();
            let path = match tool.as_str() {
                "grep" | "find" if !args.contains_key("path") => ".",
                "exec" => args.get("command").and_then(Value::as_str).ok_or(Invalid)?,
                _ => args.get("path").and_then(Value::as_str).ok_or(Invalid)?,
            };
            if path.trim().is_empty() {
                return Err(Invalid);
            }
            if internal.is_none() {
                s.pending.remove(id);
                self.gate(s, &sid, &tool, path, edited_args_json)?;
                return Ok(());
            }
            if tool != "exec" {
                let tree = self.load(&sid)?;
                updated_path_facts = Some(self.rt.path_facts(path, root(&tree).map(Path::new), &self.home)?);
            }
        }
        if let Some(confirm_id) = internal {
            s.forward(&sid, Input::ConfirmResolved { confirm_id: confirm_id.clone(), decision, updated_path_facts })?;
        } else if decision == ConfirmDecision::Cancel {
            s.forward(&sid, Input::Cancel)?;
        } else if req.can_upgrade_to_workspace == Some(true)
            && !*peer
            && matches!(decision, ConfirmDecision::Approve { upgrade_trust_mode: Some(TrustMode::Workspace) })
        {
            s.modes.insert(sid, TrustMode::Workspace);
        }
        s.pending.remove(id);
        Ok(())
    }
}
mod runs;
