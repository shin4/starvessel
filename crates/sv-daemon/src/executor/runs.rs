use super::*;
use crate::keychain::BoundSecret;
use std::mem::take;
use sv_core::context::{PromptMessage, WirePrompt};
use sv_core::loop_fsm::{Effect::*, *};
use sv_llm::{
    FinishReason as WireFinish, LlmError, LlmMessage, LlmRequest, LlmStreamEvent as Event, ProviderProfile,
    SystemSegment, ToolDefinition,
};
use sv_runtime::{HandoffSpec, RuleRunSpec, ToolDispatchRequest, ToolExecution};
use tokio::task::JoinSet;

fn tools() -> Vec<ToolDefinition> {
    [
        ("read", "path", "读取文件"),
        ("write", "path text", "创建或覆盖文件"),
        ("edit", "path old new", "精确替换唯一匹配的文本"),
        ("grep", "path pattern", "按正则搜索内容"),
        ("find", "path glob", "按通配符查找文件"),
        ("exec", "command", "以当前用户权限运行本地命令，无系统沙箱"),
    ]
    .into_iter()
    .map(|(name, fields, description)| {
        let required: Vec<_> = fields.split_whitespace().collect();
        let properties: Value = required.iter().map(|k| (k.to_string(), json!({"type":"string"}))).collect();
        let parameters = json!({"type":"object","properties":properties,"required":required});
        ToolDefinition { name: name.into(), description: description.into(), parameters }
    })
    .collect()
}

fn request(prompt: WirePrompt, model: String, workspace: bool) -> LlmRequest {
    let system = prompt.system().map(|(text, cacheable)| SystemSegment { text: text.into(), cacheable }).collect();
    use PromptMessage::*;
    let convert = |msg| match msg {
        User(text) => LlmMessage::User(text),
        Assistant { text, thought, tool_calls } => LlmMessage::Assistant { text, thought, tool_calls },
        ToolResult { call_id: id, tool_name: name, output } => LlmMessage::ToolResult { id, name, output },
    };
    let messages = prompt.messages.into_iter().map(convert).collect();
    LlmRequest { model, system, messages, tools: if workspace { tools() } else { vec![] }, ..Default::default() }
}

pub(super) struct Credentials {
    profile: ProviderProfile,
    model: String,
    first: Option<BoundSecret>,
}

// Only a checkpoint anchored on this branch can restore a projection.
fn restore(state: &mut LoopState, lineage: &[SessionEntry], tree: &SessionTree, meta: Vec<SessionEntry>) {
    let branch = lineage.iter().rposition(|e| e.branch_label.is_some()).unwrap_or(0);
    let Some((checkpoint, anchor)) = meta.into_iter().rev().find_map(|m| {
        let checkpoint = m.checkpoint?;
        let parent = m.parent?;
        let offset = lineage[branch..].iter().position(|e| e.id == parent)?;
        Some((checkpoint, branch + offset))
    }) else {
        return;
    };
    match (&checkpoint.compacted_up_to_id, &checkpoint.prefix.epoch) {
        (Some(cut), Some((summary, _)))
            if tree.get(cut).is_some()
                && sv_core::context::cut_index(lineage, cut).is_some_and(|end| end <= anchor + 1) =>
        {
            state.compacted_up_to_id = Some(cut.clone());
            state.compaction_summary = Some(summary.clone());
        }
        (None, None) => {}
        _ => return,
    }
    state.sticky_prefix = Some(checkpoint.prefix);
}

#[derive(Clone)]
struct Turn {
    id: String,
    turn: String,
    root: Option<PathBuf>,
    cancel: watch::Receiver<bool>,
}
struct Peer {
    control: mpsc::UnboundedSender<PeerControl>,
    events: mpsc::Receiver<PeerEvent>,
    buffered: Option<PeerEvent>,
    task: tokio::task::JoinHandle<(Vec<FileChangeItem>, Result<()>)>,
}

impl<B> State<B> {
    fn publish(&mut self, id: &str, events: Vec<LoopEvent>, hooks: &mut Vec<HookApplied>) -> Option<LoopBeat> {
        let mut notice = None;
        for event in events {
            let session_id = id.to_owned();
            let published = match event {
                LoopEvent::Beat(beat) if beat.state == LoopBeatKind::Done => return Some(beat),
                LoopEvent::Beat(beat) => {
                    ServerEvent::LoopBeat { session_id, beat: LoopBeat { rationale: notice.take(), ..beat } }
                }
                LoopEvent::Context(snapshot) => ServerEvent::ContextSnapshot { session_id, snapshot },
                LoopEvent::Hook(hook) => {
                    hooks.push(hook.clone());
                    ServerEvent::HookApplied { session_id, hook }
                }
                LoopEvent::PeerTrack(update) => {
                    if matches!(update.status, PeerTrackStatus::Running | PeerTrackStatus::NeedsConfirm) {
                        let latest = &mut self.runs.get_mut(id).unwrap().peer;
                        let logs = latest.take().map(|p| p.logs).unwrap_or_default();
                        *latest = Some(PeerTrackUpdate { logs, ..update.clone() });
                    }
                    ServerEvent::PeerTrack { session_id, update }
                }
                LoopEvent::PeerLog(chunks) => {
                    let peer = self.runs.get_mut(id).unwrap().peer.as_mut().expect("active peer");
                    let offset = peer.logs.len();
                    peer.logs.extend(chunks.iter().cloned());
                    ServerEvent::PeerLog { session_id, track_id: peer.track_id.clone(), offset, chunks }
                }
                LoopEvent::Notice(text) => {
                    notice = Some(text);
                    continue;
                }
            };
            self.emit(published);
        }
        None
    }
}

impl<L: LlmPort, R: RuntimePort, B: SecretBackend> EffectExecutor<L, R, B> {
    pub(super) fn credentials(&self, s: &mut State<B>, target: &ModelTarget) -> Result<Credentials> {
        let ModelTarget { provider, model } = target;
        let profile = self.providers()?.providers.remove(provider).ok_or(Invalid)?;
        profile.validate_transport()?;
        if model.is_empty()
            || model.len() > 512
            || model.chars().any(|c| c.is_control() || c.is_whitespace())
            || (profile.wire == ProviderWire::GoogleGenAi && model.contains(['/', '\\', '?', '#', '%']))
            || profile.extra_body.get("model").is_some_and(|v| v != model)
        {
            return Err(Invalid);
        }
        let first = Some(s.keys.resolve_for_request(provider, &profile.base_url)?);
        Ok(Credentials { profile, model: model.clone(), first })
    }

    pub(super) fn start(
        self: &Arc<Self>,
        s: &mut State<B>,
        id: String,
        text: String,
        items: Option<Vec<String>>,
        peer: Option<PeerInfo>,
        expected: Option<ModelTarget>,
    ) -> Result<()> {
        s.require_idle(&id)?;
        let report = self.report(&id)?;
        let tree = report.tree;
        let root = root(&tree);
        let credentials = if peer.is_none() {
            let target = self.target(s, &id)?;
            if expected.is_some_and(|seen| seen != target) {
                return Err(Invalid);
            }
            Some(self.credentials(s, &target)?)
        } else {
            None
        };
        let lineage = history(&tree, false)?;
        // Peer delegation never confirms a destination for sending the session history.
        let peer_target = peer.as_ref().and_then(|_| {
            let previous = lineage.iter().rfind(|e| e.entry_type == Kind::User)?.provider.as_ref()?;
            self.target(s, &id).ok().filter(|target| &target.provider == previous)
        });
        let notes = lineage.iter().rev().filter(|e| e.entry_type == Kind::Notes).find_map(|e| e.items.clone());
        let SessionRules { rules, project_hash, trusted_project } = s.rules_for(root, &s.global)?;
        let notes = notes.unwrap_or_default();
        let mut user = new_entry(Kind::User, Some(leaf(&tree)?));
        if let Some(Credentials { profile, model, .. }) = &credentials {
            user.provider = Some(profile.name.clone());
            user.model = Some(model.clone());
        }
        user.text = Some(text.clone());
        user.items = items;
        let turn = user.id.clone();
        let mut state = LoopState::new(LoopConfig {
            session_id: id.clone(),
            trust_mode: s.mode(&id, root),
            has_workspace: root.is_some(),
            base_system: "你是星舟，帮助用户完成开发任务。请使用相对工作区路径，如实说明执行结果。".into(),
            ..Default::default()
        });
        restore(&mut state, &lineage, &tree, report.meta_entries);
        state.last_snapshot = s.snapshots.remove(&id);
        let first = if let Some(info) = &peer {
            state.lineage = lineage;
            (state.notes, state.rules, state.project_hash, state.trusted_project) =
                (notes, rules, project_hash, trusted_project);
            Input::DelegatePeer {
                track_id: turn.clone(),
                peer_id: info.id.clone(),
                peer_name: info.name.clone(),
                task: text.clone(),
                handoff_summary: text,
                handoff_dir: root.ok_or(Invalid)?.into(),
            }
        } else {
            Input::StartTurn { text, lineage, notes, rules, project_hash, trusted_project }
        };
        let mut initial = step(state, first);
        let index = initial.append.start;
        initial.state.assign_id(index, turn.clone());
        self.append(s, &id, user.clone())?;
        initial.state.lineage[index] = user;
        initial.append.start += 1;
        let (input, rx) = mpsc::unbounded_channel();
        let (stop, cancel) = watch::channel(false);
        let job = Turn { id: id.clone(), turn: turn.clone(), root: root.map(PathBuf::from), cancel };
        let run = Run {
            workspace: root.map(str::to_owned),
            input,
            cancel: stop,
            tail: turn,
            queued: VecDeque::new(),
            peer: None,
            peer_target,
            deferred: vec![],
            outstanding: 0,
            buffer: VecDeque::new(),
        };
        s.runs.insert(id.clone(), run);
        let this = self.clone();
        let busy = self.active();
        tokio::spawn(async move {
            let _busy = busy;
            let result = this.drive(job, initial, rx, credentials, peer).await;
            let s = &mut *this.state.lock().unwrap();
            let run = s.runs.remove(&id).unwrap();
            s.pending.retain(|_, p| p.req.session_id != id);
            let (mut beat, cancelled) = result.unwrap_or_else(|err| {
                let (state, stage, rationale) = (LoopBeatKind::Done, LoopStage::Next, Some(err.to_string()));
                (LoopBeat { state, stage, headline: "运行失败".into(), turn_index: 1, step_index: 0, rationale }, false)
            });
            for mut receipt in run.queued {
                let mut end = new_entry(Kind::Meta, Some(&run.tail));
                end.input_id = Some(receipt.id.clone());
                receipt.interrupted = Some(true);
                if cancelled {
                    if let Err(err) = this.metadata(&id, &end) {
                        beat.rationale = Some(err.to_string());
                    } else {
                        receipt.interrupted = Some(false);
                    }
                }
                s.emit(delta(&id, entry_added(receipt)));
            }
            for e in run.deferred {
                if let Err(e) = this.append(s, &id, e) {
                    beat.rationale = Some(e.to_string());
                }
            }
            s.emit(ServerEvent::LoopBeat { session_id: id, beat });
        });
        Ok(())
    }

    async fn drive(
        self: &Arc<Self>,
        job: Turn,
        mut out: StepOutput,
        mut input: mpsc::UnboundedReceiver<Input>,
        mut credentials: Option<Credentials>,
        mut info: Option<PeerInfo>,
    ) -> Result<(LoopBeat, bool)> {
        let id = &job.id;
        let mut hooks = vec![];
        let mut peer: Option<Peer> = None;
        let mut settled_stream = None;
        let mut edited = false;
        let mut stream = None;
        let mut next = None;
        loop {
            let mut state = out.state;
            // A peer's last event is not durable until the supervisor and the post-scan have finished.
            if let Some(p) = peer.take_if(|_| state.active_peer.is_none()) {
                if matches!(out.effects.first(), Some(CancelPeer { .. })) {
                    p.send(PeerControl::Cancel);
                }
                let Some(LoopEvent::PeerTrack(update)) = out.events.first_mut() else { return Err(Invalid) };
                let mut entry = p.finish(update).await?;
                let mut guard = self.state.lock().unwrap();
                if let Some(mut live) = guard.runs.get_mut(id).unwrap().peer.take() {
                    live.logs.append(&mut update.logs);
                    update.logs = live.logs;
                }
                entry.peer_track = Some(update.clone());
                if let Some(item) = state.lineage.get_mut(out.append.start).filter(|e| e.peer_track.is_some()) {
                    *item = entry;
                } else {
                    self.append(&mut guard, id, entry)?;
                }
            }
            let done = {
                let s = &mut *self.state.lock().unwrap();
                self.commit(s, &mut state, out.append, settled_stream.take(), &mut hooks, &mut credentials)?;
                // Replace an edited approval atomically, before publishing the new checking beats.
                if let Some(req) = state.pending_confirm.as_ref().filter(|_| edited) {
                    s.confirm(req.clone(), false);
                }
                s.publish(id, out.events, &mut hooks)
            };
            let stopping = *job.cancel.borrow() && state.phase != LoopBeatKind::Done && state.active_peer.is_none();
            for effect in out.effects {
                match effect {
                    // Commit an in-flight batch before cancelling. No further effects may start.
                    _ if stopping => {
                        next = Some(Input::Cancel);
                        break;
                    }
                    RequestConfirm(req) if !edited => self.state.lock().unwrap().confirm(req, peer.is_some()),
                    RequestConfirm(_) => {}
                    ResolvePathFacts { requests } => {
                        let (this, root) = (self.clone(), job.root.clone());
                        let facts = tokio::task::spawn_blocking(move || {
                            let resolve = |r: PathFactsRequest| {
                                let facts = this.rt.path_facts(&r.path, root.as_deref(), &this.home).ok()?;
                                Some((r.call_id, facts))
                            };
                            requests.into_iter().filter_map(resolve).collect()
                        })
                        .await
                        .map_err(|_| Invalid)?;
                        next = Some(Input::PathFactsResolved { facts });
                    }
                    StreamModel { prompt } | CompactContext { prompt } => {
                        let compact = state.phase == LoopBeatKind::Compacting;
                        if !compact {
                            let s = &mut *self.state.lock().unwrap();
                            let mut meta = new_entry(Kind::Meta, Some(&s.runs[id].tail));
                            meta.checkpoint = Some(ContextCheckpoint {
                                prefix: state.sticky_prefix.clone().ok_or(Invalid)?,
                                compacted_up_to_id: state.compacted_up_to_id.clone(),
                            });
                            self.metadata(id, &meta)?;
                        }
                        stream = (!compact).then(|| tree::format_entry_id(rand::random()));
                        let beat = LoopBeat {
                            state: state.phase,
                            stage: state.stage,
                            headline: if compact { "精简历史" } else { "模型思考" }.into(),
                            turn_index: state.turn_index,
                            step_index: state.step_index,
                            rationale: None,
                        };
                        let credentials = credentials.as_mut().ok_or(Invalid)?;
                        let call = self.model(&job, prompt, credentials, stream.as_deref(), beat);
                        let mut cancel = job.cancel.clone();
                        let result = tokio::select! {
                            biased;
                            _ = cancel.wait_for(|stop| *stop) => { next = Some(Input::Cancel); break; }
                            result = call => result,
                        };
                        let m = result.unwrap_or_else(|e| ModelOutcome {
                            finish_reason: match e {
                                Llm(LlmError::ContextOverflow) => FinishReason::ContextOverflow,
                                Llm(LlmError::InvalidToolCall) => FinishReason::InvalidToolCall,
                                e => FinishReason::Error(e.to_string()),
                            },
                            ..Default::default()
                        });
                        let stopped = m.finish_reason == FinishReason::Stop && !m.truncated_tool_calls;
                        next = Some(match m.finish_reason {
                            _ if !compact => Input::ModelDone(m),
                            FinishReason::Error(error) => Input::CompactionFailed { error },
                            _ if stopped && m.tool_calls.is_empty() && !m.text.trim().is_empty() => {
                                Input::CompactionDone { summary: m.text }
                            }
                            _ => Input::CompactionFailed { error: "精简历史失败".into() },
                        });
                    }
                    RunToolBatch { mode, calls } => next = Some(self.batch(&job, mode, calls).await?),
                    RunRuleCommand { rule_id, argv, timeout_secs, .. } => {
                        let (keys, scrub_wildcard_secrets, _) = self.environment();
                        let timeout = Duration::from_secs(timeout_secs.min(30));
                        let workspace_root = job.root.clone().ok_or(Invalid)?;
                        let byok_secrets = &keys;
                        let spec =
                            RuleRunSpec { workspace_root, argv: &argv, timeout, byok_secrets, scrub_wildcard_secrets };
                        let r = self.rt.run_rule_command(spec, Some(job.cancel.clone())).await;
                        if *job.cancel.borrow() || r.as_ref().is_ok_and(|r| r.cancelled) {
                            next = Some(Input::Cancel);
                            break;
                        }
                        let (exit_code, stderr_snippet, duration_ms) = match r {
                            Ok(r) if r.timed_out => (-1, "规则执行超时".into(), r.duration_ms),
                            Ok(r) => (r.exit_code.unwrap_or(-1), r.feedback_stderr, r.duration_ms),
                            Err(e) => (-1, e.to_string(), 0),
                        };
                        next = Some(Input::RuleRunCompleted { rule_id, exit_code, stderr_snippet, duration_ms });
                    }
                    RunPeer { task, handoff_summary, .. } => {
                        peer = Some(self.peer(&job, info.take().ok_or(Invalid)?, task, handoff_summary)?);
                    }
                    SteerPeer { text, .. } => peer.as_ref().ok_or(Invalid)?.send(PeerControl::Steer(text)),
                    ResolvePeerConfirm { confirm_id, decision, .. } => {
                        peer.as_ref().ok_or(Invalid)?.send(PeerControl::Confirm(confirm_id, decision));
                    }
                    CancelPeer { .. } => continue, // Handled before publishing the terminal track.
                    CompleteTurn { reason } => {
                        let s = &mut *self.state.lock().unwrap();
                        if !hooks.is_empty() {
                            let mut meta = new_entry(Kind::Meta, None);
                            meta.hook_applied = Some(hooks);
                            self.append(s, id, meta)?;
                        }
                        if let Some(snapshot) = state.last_snapshot {
                            s.snapshots.insert(id.clone(), snapshot);
                        }
                        let mut beat = done.ok_or(Invalid)?;
                        let cancelled = reason == StopReason::Cancelled;
                        beat.rationale = stop_message(reason);
                        return Ok((beat, cancelled));
                    }
                }
            }
            // User commands queued while an atomic effect ran go through the same step/event path.
            let event = if let Some(p) = &mut peer {
                tokio::select! {
                    biased;
                    cmd = input.recv() => cmd.ok_or(NotFound)?,
                    e = p.next() => Input::PeerEvent(peer_event(e,&job.turn,id)),
                }
            } else if let Some(result) = next.take() {
                match input.try_recv() {
                    Ok(Input::Cancel) if matches!(result, Input::ToolBatchCompleted { .. }) => result,
                    Ok(command) => {
                        next = Some(result);
                        command
                    }
                    Err(_) => result,
                }
            } else {
                input.recv().await.ok_or(NotFound)?
            };
            edited = matches!(event, Input::ConfirmResolved { decision: ConfirmDecision::EditAndApprove { .. }, .. });
            let settled = matches!(event, Input::ModelDone(_) | Input::Cancel);
            let confirming_in_ask =
                matches!(event, Input::ConfirmResolved { .. }) && state.config.trust_mode == TrustMode::Ask;
            if matches!(event, Input::PeerEvent(PeerEvent::Completed { .. })) && !state.follow_up_queue.is_empty() {
                let s = self.state.lock().unwrap();
                let pinned = s.runs[id].peer_target.as_ref();
                if pinned.is_none() || self.target(&s, id).ok().as_ref() != pinned {
                    // Leave the receipts unsent for the normal destination confirmation flow.
                    state.follow_up_queue.clear();
                }
            }
            out = step(state, event);
            if let (Some(p), [LoopEvent::PeerLog(chunks)]) = (&mut peer, out.events.as_mut_slice()) {
                p.drain_log(chunks);
            }
            if confirming_in_ask && out.state.config.trust_mode == TrustMode::Workspace {
                self.state.lock().unwrap().modes.insert(id.clone(), TrustMode::Workspace);
            }
            if settled {
                settled_stream = stream.take();
            }
        }
    }

    // The kernel supplies a single ordered append range. Assign durable identities
    // before another effect can observe a compaction cut or publish a request.
    fn commit(
        &self,
        s: &mut State<B>,
        state: &mut LoopState,
        range: std::ops::Range<usize>,
        stream: Option<String>,
        hooks: &mut Vec<HookApplied>,
        credentials: &mut Option<Credentials>,
    ) -> Result<()> {
        let session = state.config.session_id.clone();
        let id = session.as_str();
        let mut tokens_generated = None;
        for index in range {
            let kind = state.lineage[index].entry_type;
            let run = s.runs.get(id).ok_or(Invalid)?;
            if matches!(kind, Kind::Steer | Kind::FollowUp) {
                // A cancelled tool batch can still settle, but cannot start the next model call.
                if *run.cancel.borrow() && state.active_peer.is_none() {
                    continue;
                }
                let pos = run.queued.iter().position(|e| e.queued_kind == Some(kind)).ok_or(Invalid)?;
                state.lineage[index].input_id = Some(run.queued[pos].id.clone());
                // A peer runs without model credentials. Only an explicit follow-up after
                // definite success may resume the session model.
                if kind == Kind::FollowUp && credentials.is_none() {
                    let previous = &state.lineage[index - 1];
                    if previous.interrupted == Some(true) {
                        return Err(Invalid);
                    }
                    let target = self.target(s, id)?;
                    if run.peer_target.as_ref() != Some(&target) {
                        return Err(Invalid);
                    }
                    *credentials = Some(self.credentials(s, &target)?);
                }
            }
            let run = s.runs.get_mut(id).unwrap();
            let durable = match kind {
                Kind::Assistant if state.lineage[index].peer_track.is_some() => state.lineage[index].id.clone(),
                Kind::Assistant => stream.clone().ok_or(Invalid)?,
                Kind::ToolResult if state.lineage[index].ts != 0 => state.lineage[index].id.clone(),
                _ => tree::format_entry_id(rand::random()),
            };
            state.assign_id(index, durable);
            let e = &mut state.lineage[index];
            if e.ts == 0 {
                e.ts = timestamp();
            }
            e.parent = Some(run.tail.clone());
            if kind == Kind::Assistant && e.peer_track.is_none() {
                tokens_generated = e.usage.as_ref().map(|u| u.output);
                e.hook_applied = (!hooks.is_empty()).then(|| take(hooks));
                run.outstanding = e.tool_calls.as_ref().map_or(0, Vec::len);
            }
            self.append(s, id, e.clone())?;
            let run = s.runs.get_mut(id).unwrap();
            if let Some(input_id) = &e.input_id {
                run.queued.retain(|q| q.id != *input_id);
            }
            if kind == Kind::ToolResult {
                run.buffer.clear();
                run.outstanding -= 1;
                if run.outstanding == 0 {
                    for note in take(&mut run.deferred) {
                        self.append(s, id, note)?;
                    }
                }
            }
        }
        if let Some(entry_id) = stream {
            s.delta(id, StreamDelta::StreamDone { entry_id, tokens_generated });
        }
        Ok(())
    }

    fn peer(self: &Arc<Self>, job: &Turn, info: PeerInfo, task: String, handoff_summary: String) -> Result<Peer> {
        let (control, rx) = mpsc::unbounded_channel();
        let (tx, events) = mpsc::channel(32);
        let (byok_secrets, scrub_wildcard_secrets, _) = self.environment();
        let root = job.root.clone().ok_or(Invalid)?;
        let spec = HandoffSpec {
            session_id: job.id.clone(),
            turn_id: job.turn.clone(),
            workspace_root: root.clone(),
            task,
            handoff_summary,
            byok_secrets,
            scrub_wildcard_secrets,
            undo_sessions_dir: Some(self.rt.storage().sessions_dir()),
        };
        let this = self.clone();
        let task = tokio::spawn(async move {
            let mut changes = vec![];
            let run = this.rt.delegate(info, spec, rx, tx);
            let result = observe(&this.rt, &root, FileChangeSource::ExternalPeer, &mut changes, run).await;
            (changes, result)
        });
        Ok(Peer { control, events, task, buffered: None })
    }

    async fn batch(self: &Arc<Self>, job: &Turn, mode: BatchMode, calls: Vec<ApprovedToolCall>) -> Result<Input> {
        let mut tasks = JoinSet::new();
        let mut results = Vec::with_capacity(calls.len());
        for call in calls {
            if mode == BatchMode::SerialWrite {
                results.push(self.tool(job, call).await);
            } else {
                let (this, job) = (self.clone(), job.clone());
                tasks.spawn(async move { this.tool(&job, call).await });
            }
        }
        while let Some(r) = tasks.join_next().await {
            results.push(r.map_err(|_| Invalid)?);
        }
        Ok(Input::ToolBatchCompleted { results })
    }
    fn environment(&self) -> (Vec<String>, bool, Option<String>) {
        let s = self.state.lock().unwrap();
        (s.keys.loaded_secrets(), s.config.scrub_wildcard_secrets, s.config.shell_override.clone())
    }

    async fn tool(&self, job: &Turn, approved: ApprovedToolCall) -> ToolExecutionResult {
        let Turn { id, turn, root, cancel } = job;
        let root = root.as_deref().expect("kernel only approves tools with a workspace");
        let (byok_secrets, scrub_wildcard_secrets, shell_override) = self.environment();
        let call = approved.call;
        let entry_id = tree::format_entry_id(rand::random());
        let mut changes = vec![];
        let req = ToolDispatchRequest {
            workspace_root: root,
            store: self.rt.storage(),
            session_id: id,
            turn_id: turn,
            call: &call,
            approved: approved.path_facts,
            byok_secrets,
            scrub_wildcard_secrets,
            shell_override,
            exec_timeout: None,
        };
        let effect = self.rt.dispatch_tool(req, Some(cancel.clone()), |chunk| {
            let d = StreamDelta::TextDelta { entry_id: entry_id.clone(), chunk: chunk.into() };
            self.state.lock().unwrap().delta(id, d);
        });
        let result = if call.name == "exec" {
            observe(&self.rt, root, FileChangeSource::ExternalExec, &mut changes, effect).await
        } else {
            effect.await
        };
        let mut out = result.unwrap_or_else(|err| {
            let output = if let Runtime(e) = err { e.to_string() } else { err.to_string() };
            ToolExecution { summary: output.clone(), output, ..Default::default() }
        });
        if let Some(notice) = out.notice {
            out.summary = format!("{} · {notice}", out.summary);
        }
        changes.extend(out.file_change);
        let modified_paths = changes.iter().map(|c| c.path.clone()).collect();
        let ToolExecution { ok, output, duration_ms, blob, summary, .. } = out;
        ToolExecutionResult {
            call_id: call.id,
            tool_name: call.name,
            ok,
            output,
            duration_ms,
            blob,
            modified_paths,
            summary: Some(summary),
            changes: (!changes.is_empty()).then_some(changes),
            identity: Some((entry_id, timestamp())),
        }
    }

    async fn model(
        self: &Arc<Self>,
        job: &Turn,
        prompt: WirePrompt,
        credentials: &mut Credentials,
        entry: Option<&str>,
        beat: LoopBeat,
    ) -> Result<ModelOutcome> {
        let request = request(prompt, credentials.model.clone(), job.root.is_some() && entry.is_some());
        for attempt in 1.. {
            // Text already on screen must not be written twice.
            let mut shown = false;
            let error = match self.attempt(job, request.clone(), credentials, entry, &mut shown).await {
                Err(Llm(e)) if !shown => e,
                result => return result,
            };
            let Some(delay) = retry_delay(&error, attempt) else { return Err(Llm(error)) };
            let seconds = delay.as_secs_f64().ceil();
            let headline = format!("模型服务暂不可用，{seconds} 秒后重试（{attempt}/{MAX_RETRIES}）");
            let show = |beat| {
                let session_id = job.id.clone();
                self.state.lock().unwrap().emit(ServerEvent::LoopBeat { session_id, beat });
            };
            show(LoopBeat { headline, ..beat.clone() });
            tokio::time::sleep(delay).await;
            show(beat.clone());
        }
        unreachable!()
    }

    async fn attempt(
        self: &Arc<Self>,
        job: &Turn,
        request: LlmRequest,
        credentials: &mut Credentials,
        entry: Option<&str>,
        shown: &mut bool,
    ) -> Result<ModelOutcome> {
        // Pin the wire and model across tools and compaction, but recheck the bound secret on each call.
        let profile = credentials.profile.clone();
        let secret = match credentials.first.take() {
            Some(key) => key,
            None => {
                let this = self.clone();
                let (name, url) = (profile.name.clone(), profile.base_url.clone());
                let wire = profile.wire;
                tokio::task::spawn_blocking(move || {
                    let live = this.providers()?.providers.remove(&name).ok_or(Invalid)?;
                    live.validate_transport()?;
                    if live.base_url != url || live.wire != wire {
                        return Err(HostMismatch);
                    }
                    this.state.lock().unwrap().keys.resolve_for_request(&name, &url)
                })
                .await
                .map_err(|_| Invalid)??
            }
        };
        let (tx, events) = mpsc::channel(64);
        let (_, out) = tokio::try_join!(
            self.llm.stream_chat(profile, request, secret, tx),
            self.consume(&job.id, entry, events, shown)
        )?;
        Ok(out)
    }

    async fn consume(
        &self,
        id: &str,
        entry: Option<&str>,
        mut events: mpsc::Receiver<Event>,
        shown: &mut bool,
    ) -> Result<ModelOutcome> {
        let (mut text, mut last_usage) = (String::new(), None);
        let mut chunk = String::new();
        let mut thinking_channel = false;
        let mut deadline = Instant::now();
        let flush = |chunk: &mut String, thought| {
            if let Some(entry) = entry.filter(|_| !chunk.is_empty()) {
                let (entry_id, chunk) = (entry.to_owned(), take(chunk));
                let part = match thought {
                    true => StreamDelta::ThoughtDelta { entry_id, chunk },
                    false => StreamDelta::TextDelta { entry_id, chunk },
                };
                self.state.lock().unwrap().delta(id, part);
            }
        };
        loop {
            let event = tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline), if !chunk.is_empty() => {
                    flush(&mut chunk, thinking_channel);
                    continue;
                }
                event = events.recv() => event.ok_or(LlmError::UnexpectedEof)?,
            };
            let (thinking, part) = match event {
                Event::TextDelta(part) => {
                    text.push_str(&part);
                    (false, part)
                }
                Event::ThoughtDelta(text) => (true, text),
                Event::Done { assembled_thought: thought, tool_calls, usage, truncated_tool_calls, finish_reason } => {
                    flush(&mut chunk, thinking_channel);
                    let finish_reason = finish(finish_reason);
                    let usage = usage.or(last_usage);
                    return Ok(ModelOutcome { text, thought, usage, tool_calls, truncated_tool_calls, finish_reason });
                }
                Event::Usage(u) => {
                    last_usage = Some(u);
                    continue;
                }
                Event::ToolCallDelta { .. } => continue,
            };
            if entry.is_none() {
                continue;
            }
            *shown = true;
            if thinking != thinking_channel {
                flush(&mut chunk, thinking_channel);
            }
            if chunk.is_empty() {
                deadline = Instant::now() + Duration::from_millis(30);
            }
            thinking_channel = thinking;
            chunk.push_str(&part);
        }
    }
}

const MAX_RETRIES: u32 = 3;

/// Retry only what passes on its own. Timeouts are not retried: each one already took the full wait.
fn retry_delay(error: &LlmError, attempt: u32) -> Option<Duration> {
    let asked = match error {
        LlmError::Busy { retry_after, .. } => *retry_after,
        LlmError::Transport => None,
        _ => return None,
    };
    let backoff = || Duration::from_secs(1 << (attempt - 1)).mul_f64(1.0 - rand::random::<f64>() * 0.25);
    // A longer wait is the user's call.
    Some(asked.unwrap_or_else(backoff)).filter(|d| attempt <= MAX_RETRIES && *d <= Duration::from_secs(60))
}

fn finish(reason: WireFinish) -> FinishReason {
    match reason {
        WireFinish::Stop => FinishReason::Stop,
        WireFinish::Length => FinishReason::Length,
        WireFinish::ToolCalls => FinishReason::ToolCalls,
        WireFinish::ContentFilter => FinishReason::ContentFilter,
        WireFinish::Other(reason) => match reason.to_ascii_lowercase().as_str() {
            "context_overflow"
            | "context_length_exceeded"
            | "context_window_exceeded"
            | "model_context_window_exceeded"
            | "contextoverflow" => FinishReason::ContextOverflow,
            _ => FinishReason::Error("模型异常结束".into()),
        },
    }
}

fn peer_event(event: Option<PeerEvent>, turn: &str, id: &str) -> PeerEvent {
    use PeerEvent::*;
    let Some(mut e) = event else {
        return Failed { track_id: turn.into(), error: "外部引擎连接中断".into(), uncertain: true };
    };
    // A dedicated delegate owns one channel. Runtime IDs originate after the handshake.
    let track = match &mut e {
        Started { track_id, .. }
        | Progress { track_id, .. }
        | OutputChunk { track_id, .. }
        | Completed { track_id, .. }
        | Failed { track_id, .. }
        | Cancelled { track_id, .. } => track_id,
        ConfirmRequested { track_id, req, .. } => {
            req.session_id = id.into();
            req.can_upgrade_to_workspace = Some(false);
            track_id
        }
    };
    *track = turn.into();
    e
}

fn stop_message(reason: StopReason) -> Option<String> {
    Some(match reason {
        StopReason::Completed => return None,
        StopReason::Cancelled => "已取消".into(),
        StopReason::Error(e) => e,
        StopReason::ContentFilter => "模型拒绝回复".into(),
        StopReason::ContextOverflow => "上下文超出上限".into(),
        StopReason::LengthLimit => "输出超过长度上限".into(),
        StopReason::Stuck => "工具连续失败".into(),
        StopReason::MaxTurns => "达到轮次上限".into(),
    })
}

impl Peer {
    async fn next(&mut self) -> Option<PeerEvent> {
        if self.buffered.is_some() {
            return self.buffered.take();
        }
        self.events.recv().await
    }
    // Coalesce only immediately available output. Never cross a control/status event.
    fn drain_log(&mut self, chunks: &mut Vec<String>) {
        while chunks.len() < 32 {
            match self.events.try_recv() {
                Ok(PeerEvent::OutputChunk { text, .. }) => chunks.push(text),
                Ok(other) => {
                    self.buffered = Some(other);
                    break;
                }
                Err(_) => break,
            }
        }
    }
    fn send(&self, cmd: PeerControl) {
        let _ = self.control.send(cmd);
    }
    async fn finish(mut self, update: &mut PeerTrackUpdate) -> Result<SessionEntry> {
        let mut entry = new_entry(Kind::Assistant, None);
        drop(self.control);
        while let Some(e) = match self.buffered.take() {
            Some(e) => Some(e),
            None => self.events.recv().await,
        } {
            match e {
                PeerEvent::Cancelled { uncertain: false, .. } => update.status = PeerTrackStatus::Cancelled,
                PeerEvent::OutputChunk { text, .. } => update.logs.push(text),
                _ => {}
            }
        }
        let (changes, result) = self.task.await.map_err(|_| Invalid)?;
        entry.changes = Some(changes);
        if let Err(err) = result {
            update.status = PeerTrackStatus::Uncertain;
            entry.summary = Some(err.to_string());
        }
        if update.status != PeerTrackStatus::Done {
            entry.interrupted = Some(true);
            entry.uncertain = Some(update.status == PeerTrackStatus::Uncertain);
            update.progress_text =
                if entry.uncertain == Some(true) { "已停止，外部改动需核实" } else { "已取消" }.into();
        }
        entry.text = Some(update.progress_text.clone());
        Ok(entry)
    }
}
