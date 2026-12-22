//! Run to the next external effect. Only the executor performs I/O.
pub use crate::rules::{ApprovedToolCall, PathFactsRequest};
use crate::{context::*, rules::*, tree};
use std::collections::{HashMap, HashSet, VecDeque};
use std::mem::take;
use sv_types::{LoopBeatKind::*, RuleSlot::*, SessionEntryType as Entry, *};
use tree::with_defaults;
use Effect::*;
use PolicyDecision::*;
use ToolEvalContext as Policy;

config! {
    #[derive(Debug, Clone)]
    pub struct LoopConfig {
        session_id: String = String::new(), base_system: String = String::new(),
        has_workspace: bool = false, trust_mode: TrustMode = TrustMode::Ask,
        max_turns: u32 = 24, context_limit_tokens: u64 = ContextConfig::default().limit_tokens,
        compact_threshold_ratio: f64 = ContextConfig::default().compact_threshold_ratio,
        stuck_repeat_threshold: u32 = 3, max_length_retries: u32 = 2,
    }
}
const CUT_OFF: &str = "输出被截断，整批工具均未执行。请缩短回复并拆分调用。";
const BAD_CALL: &str = "工具调用不是有效的 JSON，均未执行。请检查转义后重新调用。";
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum FinishReason {
    #[default]
    Stop,
    ToolCalls,
    Length,
    InvalidToolCall,
    ContextOverflow,
    ContentFilter,
    Error(String),
}
#[derive(Debug, Clone, Default)]
pub struct ModelOutcome {
    pub text: String,
    pub thought: Option<ThoughtBlock>,
    pub tool_calls: Vec<ToolCallItem>,
    pub finish_reason: FinishReason,
    pub truncated_tool_calls: bool,
    pub usage: Option<TokenUsage>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopReason {
    Completed,
    Cancelled,
    MaxTurns,
    Stuck,
    LengthLimit,
    ContextOverflow,
    ContentFilter,
    Error(String),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchMode {
    ParallelReadOnly,
    SerialWrite,
}
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ToolExecutionResult {
    pub call_id: String,
    pub tool_name: String,
    pub ok: bool,
    pub skipped: bool,
    pub output: String,
    pub duration_ms: u64,
    pub blob: Option<String>,
    pub modified_paths: Vec<String>,
}
pub type ToolResultNote = ToolExecutionResult;

#[derive(Debug)]
pub enum LoopInput {
    StartTurn {
        text: String,
        lineage: Vec<SessionEntry>,
        notes: Vec<String>,
        rules: Vec<Rule>,
        project_hash: Option<String>,
        trusted_project: Option<TrustedProjectState>,
    },
    SetTrustMode(TrustMode),
    UpdateNotes(Vec<String>),
    UpdateRules {
        rules: Vec<Rule>,
        project_hash: Option<String>,
        trusted_project: Option<TrustedProjectState>,
    },
    CompactionDone {
        summary: String,
    },
    CompactionFailed {
        error: String,
    },
    ModelDone(ModelOutcome),
    PathFactsResolved {
        facts: Vec<(String, PathFacts)>,
    },
    ConfirmResolved {
        confirm_id: String,
        decision: ConfirmDecision,
        updated_path_facts: Option<PathFacts>,
    },
    ToolBatchCompleted {
        results: Vec<ToolExecutionResult>,
    },
    RuleRunCompleted {
        rule_id: String,
        exit_code: i32,
        stderr_snippet: String,
        duration_ms: u64,
    },
    DelegatePeer {
        track_id: String,
        peer_id: String,
        peer_name: String,
        task: String,
        handoff_summary: String,
        handoff_dir: String,
    },
    PeerEvent(PeerEvent),
    Steer(String),
    FollowUp(String),
    Cancel,
}
#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    CompactContext {
        prompt: WirePrompt,
    },
    StreamModel {
        prompt: WirePrompt,
        context_snapshot: ContextSnapshot,
        entry_context: EntryContext,
    },
    ResolvePathFacts {
        requests: Vec<PathFactsRequest>,
    },
    RequestConfirm(ConfirmRequest),
    RunToolBatch {
        mode: BatchMode,
        calls: Vec<ApprovedToolCall>,
    },
    RunRuleCommand {
        rule_id: String,
        rule_name: String,
        slot: RuleSlot,
        argv: Vec<String>,
        timeout_secs: u64,
        on_nonzero: RuleOnNonZero,
    },
    RunPeer {
        track_id: String,
        peer_id: String,
        task: String,
        handoff_summary: String,
        handoff_dir: String,
    },
    SteerPeer {
        track_id: String,
        text: String,
    },
    ResolvePeerConfirm {
        track_id: String,
        confirm_id: String,
        decision: ConfirmDecision,
    },
    CancelPeer {
        track_id: String,
    },
    RecordToolResult(ToolResultNote),
    CompleteTurn {
        reason: StopReason,
    },
}
#[derive(Debug, Clone, PartialEq)]
pub enum LoopEvent {
    Beat(LoopBeat),
    Context(ContextSnapshot),
    Hook(HookApplied),
    PeerTrack(PeerTrackUpdate),
    Notice(String),
}
#[derive(Debug)]
pub struct StepOutput {
    pub state: LoopState,
    pub effects: Vec<Effect>,
    pub events: Vec<LoopEvent>,
}
#[derive(Debug, Default)]
struct Pending {
    checking: VecDeque<ApprovedToolCall>,
    ready: VecDeque<ApprovedToolCall>,
    running: Vec<ApprovedToolCall>,
    hooks: VecDeque<Rule>,
    command: Option<Rule>,
    feedback: Vec<String>,
    context: EntryContext,
    cut: Option<String>,
    had_tools: bool,
    checked_stop: bool,
    recheck: bool,
}
#[derive(Debug)]
pub struct LoopState {
    pub config: LoopConfig,
    pub phase: LoopBeatKind,
    pub stage: LoopStage,
    pub turn_index: u32,
    pub step_index: u32,
    pub sticky_prefix: Option<StickyPrefix>,
    pub last_snapshot: Option<ContextSnapshot>,
    pub compaction_summary: Option<String>,
    pub compacted_up_to_id: Option<String>,
    pub overflow_compacted_this_turn: bool,
    pub length_retries: u32,
    pub steer_queue: VecDeque<String>,
    pub follow_up_queue: VecDeque<String>,
    pub lineage: Vec<SessionEntry>,
    pub notes: Vec<String>,
    pub rules: Vec<Rule>,
    pub project_hash: Option<String>,
    pub trusted_project: Option<TrustedProjectState>,
    pub modified_paths: Vec<String>,
    pub rule_trigger_counts: HashMap<String, u32>,
    pub stuck_interventions: u32,
    pub consecutive_failures: u32,
    pub last_failure_sig: Option<String>,
    pub pending_confirm: Option<ConfirmRequest>,
    pub active_peer: Option<PeerTrackUpdate>,
    pending: Pending,
}
impl LoopState {
    pub fn new(config: LoopConfig) -> Self {
        with_defaults! {
            Self { config, phase: Idle, stage: LoopStage::Assemble, }
            default {
                turn_index, step_index, sticky_prefix, last_snapshot, compaction_summary,
                compacted_up_to_id, overflow_compacted_this_turn, length_retries,
                steer_queue, follow_up_queue, lineage, notes, rules, project_hash,
                trusted_project, modified_paths, rule_trigger_counts, stuck_interventions,
                consecutive_failures, last_failure_sig, pending_confirm, active_peer, pending,
            }
        }
    }
    fn reset_from_done(&mut self) {
        if self.phase != Done {
            return;
        }
        let mut next = Self::new(take(&mut self.config));
        next.sticky_prefix = self.sticky_prefix.take();
        next.last_snapshot = self.last_snapshot.take();
        next.step_index = self.step_index;
        let on_branch = |id: &String| self.lineage.iter().any(|e| &e.id == id);
        if self.compacted_up_to_id.as_ref().is_some_and(on_branch) {
            next.compacted_up_to_id = self.compacted_up_to_id.take();
            next.compaction_summary = self.compaction_summary.take();
        }
        next.lineage = take(&mut self.lineage);
        (next.notes, next.rules) = (take(&mut self.notes), take(&mut self.rules));
        next.project_hash = self.project_hash.take();
        next.trusted_project = self.trusted_project.take();
        *self = next;
    }
    // Local IDs are only for projection. The storage owner assigns durable IDs and timestamps.
    fn append(&mut self, kind: Entry, text: Option<String>) -> &mut SessionEntry {
        let id = (self.lineage.len() as u32..)
            .map(tree::format_entry_id)
            .find(|id| !self.lineage.iter().any(|e| e.id == *id))
            .unwrap();
        self.lineage.push(SessionEntry {
            id,
            parent: self.lineage.last().map(|e| e.id.clone()),
            entry_type: kind,
            text,
            turn_index: Some(self.turn_index),
            ..tree::empty_entry()
        });
        self.lineage.last_mut().unwrap()
    }
    fn tail(&self) -> &[SessionEntry] {
        let boundary = self.compacted_up_to_id.as_ref();
        let end = boundary.and_then(|id| self.lineage.iter().position(|e| e.id == *id));
        &self.lineage[end.map_or(0, |i| i + 1)..]
    }
    fn policy<'a>(&'a self, paths: &'a [&str], tool: Option<&'a ApprovedToolCall>) -> Policy<'a> {
        Policy {
            tool_name: tool.map_or("", |t| &t.call.name),
            command: tool.and_then(|t| t.call.args["command"].as_str()),
            path_facts: tool.and_then(|t| t.path_facts.as_ref()),
            has_workspace: self.config.has_workspace,
            trust_mode: self.config.trust_mode,
            rules: &self.rules,
            project_hash: self.project_hash.as_deref(),
            trusted_project: self.trusted_project.as_ref(),
            modified_paths: paths,
            trigger_counts: Some(&self.rule_trigger_counts),
        }
    }
    fn hook_rules(&self, slot: RuleSlot, tool: Option<&ApprovedToolCall>) -> VecDeque<Rule> {
        let paths = self.paths();
        let ctx = self.policy(&paths, tool);
        ctx.hooks(slot).map(|h| h.rule.clone()).collect()
    }
    fn paths(&self) -> Vec<&str> {
        self.modified_paths.iter().map(String::as_str).collect()
    }
}

fn hook(r: &Rule, run: Option<(i32, u64)>) -> LoopEvent {
    LoopEvent::Hook(HookApplied {
        rule_id: r.id.clone(),
        rule_name: r.name.clone(),
        slot: r.slot,
        kind: run.map_or(HookKind::Hint, |_| HookKind::Run),
        summary: rule_text(r).into(),
        exit_code: run.map(|x| x.0),
        duration_ms: run.map(|x| x.1),
    })
}

pub fn step(state: LoopState, input: LoopInput) -> StepOutput {
    let mut out = with_defaults! { StepOutput { state, } default { effects, events } };
    out.apply(input);
    out
}

impl StepOutput {
    fn beat(&mut self, state: LoopBeatKind) {
        use LoopStage::*;
        let (stage, label) = match state {
            Idle | Assembling => (Assemble, "准备上下文"),
            Compacting => (Assemble, "精简历史"),
            Reasoning => (Reason, "模型思考"),
            Checking => (Check, "检查工具"),
            Paused => (Check, "等待确认"),
            Acting => (Act, "执行中"),
            Settling => (Next, "整理结果"),
            Done => (Next, "已结束"),
        };
        let s = &mut self.state;
        (s.phase, s.stage) = (state, stage);
        s.step_index += 1;
        self.events.push(LoopEvent::Beat(LoopBeat {
            turn_index: s.turn_index,
            step_index: s.step_index,
            stage,
            state,
            headline: label.into(),
            rationale: None,
        }));
    }
    fn finish(&mut self, reason: StopReason) {
        self.state.pending_confirm = None;
        self.state.pending = Pending::default();
        self.beat(Done);
        self.effects.push(CompleteTurn { reason });
    }
    fn apply(&mut self, input: LoopInput) {
        use LoopInput::*;
        let s = &mut self.state;
        let idle = matches!(s.phase, Idle | Done);
        match input {
            StartTurn {
                text,
                lineage,
                notes,
                rules,
                project_hash,
                trusted_project,
            } if idle => {
                (s.lineage, s.notes, s.rules) = (lineage, notes, rules);
                (s.project_hash, s.trusted_project) = (project_hash, trusted_project);
                s.reset_from_done();
                s.turn_index = 1;
                s.append(Entry::User, Some(text));
                self.assemble();
            }
            SetTrustMode(mode) => {
                s.pending.recheck |= mode != s.config.trust_mode && !s.pending.ready.is_empty();
                s.config.trust_mode = mode;
            }
            UpdateNotes(notes) => s.notes = notes,
            UpdateRules {
                rules,
                project_hash,
                trusted_project,
            } => {
                s.rules = rules;
                (s.project_hash, s.trusted_project) = (project_hash, trusted_project);
                s.pending.hooks.clear();
                s.pending.recheck |= !s.pending.ready.is_empty();
            }
            Cancel if !idle => {
                if let Some(mut p) = s.active_peer.take() {
                    let track_id = p.track_id.clone();
                    self.effects.push(CancelPeer { track_id });
                    p.status = PeerTrackStatus::Uncertain;
                    p.pending_confirm_label = None;
                    self.events.push(LoopEvent::PeerTrack(p));
                }
                self.finish(StopReason::Cancelled);
            }
            FollowUp(text) if !idle => s.follow_up_queue.push_back(text),
            Steer(text) if !idle => match &s.active_peer {
                Some(p) => {
                    let track_id = p.track_id.clone();
                    self.effects.push(SteerPeer { track_id, text });
                }
                None => s.steer_queue.push_back(text),
            },
            CompactionDone { summary } if s.phase == Compacting => {
                s.compaction_summary = Some(summary);
                s.compacted_up_to_id = s.pending.cut.take();
                self.assemble();
            }
            CompactionFailed { error } if s.phase == Compacting => {
                self.finish(StopReason::Error(error))
            }
            ModelDone(m) if s.phase == Reasoning => self.model(m),
            PathFactsResolved { facts } if s.phase == Checking => {
                for (id, facts) in facts {
                    if let Some(t) = s.pending.checking.iter_mut().find(|t| t.call.id == id) {
                        t.set_facts(facts);
                    }
                }
                self.check();
            }
            ConfirmResolved {
                confirm_id,
                decision,
                updated_path_facts,
            } => {
                let Some(req) = s.pending_confirm.take_if(|r| r.id == confirm_id) else {
                    return;
                };
                if let Some(p) = &mut s.active_peer {
                    p.pending_confirm_label = None;
                    p.status = PeerTrackStatus::Running;
                    self.effects.push(ResolvePeerConfirm {
                        track_id: p.track_id.clone(),
                        confirm_id,
                        decision,
                    });
                    self.events.push(LoopEvent::PeerTrack(p.clone()));
                    self.beat(Acting);
                } else if decision == ConfirmDecision::Cancel {
                    self.finish(StopReason::Cancelled);
                } else if s.pending.checking.is_empty() {
                    if let ConfirmDecision::Skip { reason } = decision {
                        if !reason.trim().is_empty() {
                            s.pending.feedback.push(reason);
                        }
                    }
                    self.advance();
                } else {
                    self.confirm(req, decision, updated_path_facts);
                }
            }
            ToolBatchCompleted { results } => self.results(results),
            RuleRunCompleted {
                rule_id,
                exit_code,
                stderr_snippet,
                duration_ms,
            } if s.pending.command.as_ref().is_some_and(|r| r.id == rule_id) => {
                self.rule_done(exit_code, stderr_snippet, duration_ms);
            }
            DelegatePeer {
                track_id,
                peer_id,
                peer_name,
                task,
                handoff_summary,
                handoff_dir,
            } if idle => {
                s.reset_from_done();
                s.turn_index = 1;
                s.append(Entry::User, Some(task.clone()));
                self.effects.push(RunPeer {
                    track_id: track_id.clone(),
                    peer_id: peer_id.clone(),
                    task,
                    handoff_summary: handoff_summary.clone(),
                    handoff_dir: handoff_dir.clone(),
                });
                let p = with_defaults! {
                    PeerTrackUpdate {
                        track_id, peer_id, peer_name, handoff_summary, handoff_dir,
                        status: PeerTrackStatus::Running, usage: PeerUsage::Unknown,
                    }
                    default {
                        elapsed_secs, progress_text, files_touched, files_planned,
                        pending_confirm_label, logs,
                    }
                };
                self.events.push(LoopEvent::PeerTrack(p.clone()));
                s.active_peer = Some(p);
                self.beat(Acting);
            }
            PeerEvent(e) if s.active_peer.is_some() => self.peer(e),
            _ => {}
        }
    }
    fn assemble(&mut self) {
        let compacted = self.state.phase == Compacting;
        self.beat(Assembling);
        let s = &mut self.state;
        let paths = s.paths();
        let ctx = s.policy(&paths, None);
        let hooks = evaluate_before_prompt(&ctx);
        self.events.extend(hooks.iter().map(|h| hook(h.rule, None)));
        let last = s.lineage.iter().rfind(|e| e.entry_type == Entry::Assistant);
        let view = assemble_context(&ContextBuildInput {
            base_system: &s.config.base_system,
            before_prompt_rules: &hooks,
            pinned_notes: &s.notes,
            lineage: s.tail(),
            compaction_summary: s.compaction_summary.as_deref(),
            compacted_before_id: None,
            sticky_prefix: s.sticky_prefix.as_ref(),
            previous_snapshot: s.last_snapshot.as_ref(),
            last_usage: last.and_then(|e| e.usage.as_ref()),
            limit_tokens: s.config.context_limit_tokens,
            compact_threshold_ratio: s.config.compact_threshold_ratio,
        });
        s.last_snapshot = Some(view.snapshot.clone());
        s.sticky_prefix = Some(view.sticky_prefix);
        self.events.push(LoopEvent::Context(view.snapshot.clone()));
        if view.needs_compaction && !compacted && !s.overflow_compacted_this_turn {
            return self.compact();
        }
        s.pending.context = view.entry_context.clone();
        self.beat(Reasoning);
        self.effects.push(StreamModel {
            prompt: view.wire_prompt,
            context_snapshot: view.snapshot,
            entry_context: view.entry_context,
        });
    }
    fn compact(&mut self) {
        let s = &mut self.state;
        let tail = s.tail();
        let select = |keep| select_compaction_slice(tail, keep);
        let Some(plan) = select(1).or_else(|| select(0)) else {
            return self.finish(StopReason::ContextOverflow);
        };
        let mut prompt = plan.compaction_prompt;
        if let Some(summary) = &s.compaction_summary {
            prompt.segment(summary.clone(), false);
        }
        s.pending.cut = Some(tail[plan.kept_tail_start - 1].id.clone());
        self.beat(Compacting);
        self.effects.push(CompactContext { prompt });
    }
    fn model(&mut self, m: ModelOutcome) {
        use FinishReason::*;
        let s = &mut self.state;
        match m.finish_reason {
            Error(error) => return self.finish(StopReason::Error(error)),
            ContentFilter => return self.finish(StopReason::ContentFilter),
            ContextOverflow => {
                if std::mem::replace(&mut s.overflow_compacted_this_turn, true) {
                    return self.finish(StopReason::ContextOverflow);
                }
                return self.compact();
            }
            reason if matches!(reason, Length | InvalidToolCall) || m.truncated_tool_calls => {
                let (msg, stop) = match reason {
                    InvalidToolCall => (BAD_CALL, StopReason::Stuck),
                    _ => (CUT_OFF, StopReason::LengthLimit),
                };
                if s.length_retries >= s.config.max_length_retries {
                    return self.finish(stop);
                }
                s.length_retries += 1;
                self.events.push(LoopEvent::Notice(msg.into()));
                s.append(Entry::User, Some(msg.into()));
                return self.assemble();
            }
            _ => {}
        }
        let calls = &m.tool_calls;
        let mut ids = HashSet::with_capacity(calls.len());
        if calls.iter().any(|c| c.id.is_empty() || !ids.insert(&c.id)) {
            return self.finish(StopReason::Error("工具调用编号无效".into()));
        }
        let context = take(&mut s.pending.context);
        let entry = s.append(Entry::Assistant, Some(m.text));
        entry.context = Some(context);
        (entry.thought, entry.usage) = (m.thought, m.usage);
        if calls.is_empty() {
            return self.settle();
        }
        entry.tool_calls = Some(calls.clone());
        s.pending.had_tools = true;
        let mut requests = Vec::new();
        for call in m.tool_calls {
            let tool = with_defaults! { ApprovedToolCall { call, } default { path_facts } };
            requests.extend(tool.request());
            s.pending.checking.push_back(tool);
        }
        self.resolve(requests);
    }
    fn resolve(&mut self, requests: Vec<PathFactsRequest>) {
        self.beat(Checking);
        if requests.is_empty() {
            self.check();
        } else {
            self.effects.push(ResolvePathFacts { requests });
        }
    }
    fn pause(&mut self, req: ConfirmRequest) {
        self.state.pending_confirm = Some(req.clone());
        self.beat(Paused);
        self.effects.push(RequestConfirm(req));
    }
    fn check(&mut self) {
        let s = &mut self.state;
        while let Some(t) = s.pending.checking.front() {
            let policy = evaluate_tool_call(&s.policy(&s.paths(), Some(t)));
            let mut req = s.confirmation(&t.call.name, String::new());
            match policy {
                Allow if t.valid(s.config.has_workspace) => {
                    let next = s.pending.checking.pop_front().unwrap();
                    s.pending.ready.push_back(next);
                    continue;
                }
                Skip { rule_id } => {
                    s.skip(&mut self.effects, format!("规则 {rule_id} 已跳过"));
                    continue;
                }
                Ask {
                    reason,
                    is_config_write,
                    is_high_impact,
                    can_upgrade_to_workspace,
                } => {
                    req.reason = reason.into();
                    req.is_high_impact = Some(is_high_impact);
                    req.is_config_write = Some(is_config_write);
                    req.can_upgrade_to_workspace = Some(can_upgrade_to_workspace);
                }
                EditArgs { rule_id, .. } => req.reason = format!("规则 {rule_id} 要求改参后再核验"),
                RequireWorkspace => req.reason = "请先选择工作区".into(),
                _ => req.reason = "目标无效或超出工作区".into(),
            }
            req.args_json = t.call.args.to_string();
            req.command_or_path = t.target().into();
            return self.pause(req);
        }
        self.advance();
    }
    fn confirm(&mut self, req: ConfirmRequest, choice: ConfirmDecision, facts: Option<PathFacts>) {
        use serde_json::{from_str, Value::Object};
        use ConfirmDecision::{Approve, EditAndApprove};
        let mut req = req;
        let s = &mut self.state;
        let t = &mut s.pending.checking[0];
        match choice {
            EditAndApprove { edited_args_json } => {
                let Ok(args @ Object(_)) = from_str(&edited_args_json) else {
                    req.reason = "参数必须是有效的 JSON 对象".into();
                    return self.pause(req);
                };
                t.call.args = args;
            }
            Approve { .. } if facts.is_some() && facts != t.path_facts => {}
            Approve { upgrade_trust_mode } => {
                let t = &s.pending.checking[0];
                let policy = evaluate_tool_call(&s.policy(&s.paths(), Some(t)));
                let can_upgrade = match policy {
                    Skip { .. } | EditArgs { .. } | RequireWorkspace => return self.check(),
                    Ask {
                        can_upgrade_to_workspace,
                        ..
                    } => can_upgrade_to_workspace,
                    Allow => false,
                };
                if !t.valid(s.config.has_workspace) {
                    req.reason = "请检查工作区和目标，修改参数或跳过".into();
                    return self.pause(req);
                }
                if can_upgrade
                    && req.can_upgrade_to_workspace == Some(true)
                    && upgrade_trust_mode == Some(TrustMode::Workspace)
                {
                    s.config.trust_mode = TrustMode::Workspace;
                }
                let next = s.pending.checking.pop_front().unwrap();
                s.pending.ready.push_back(next);
                return self.resolve(vec![]);
            }
            ConfirmDecision::Skip { reason } => {
                s.skip(&mut self.effects, reason);
                if s.pending.checking.is_empty() && s.pending.ready.is_empty() {
                    return self.advance();
                }
                return self.resolve(vec![]);
            }
            ConfirmDecision::Cancel => unreachable!(),
        }
        // An edit or a changed target invalidates the previous approval.
        t.path_facts = None;
        if let Some(facts) = facts {
            t.set_facts(facts);
        }
        let requests = t.request().into_iter().collect();
        self.resolve(requests);
    }
    fn results(&mut self, results: Vec<ToolExecutionResult>) {
        let s = &mut self.state;
        let running = &mut s.pending.running;
        if running.is_empty() || results.len() != running.len() {
            return;
        }
        let by_id = results.into_iter().map(|r| (r.call_id.clone(), r));
        let mut results: HashMap<_, _> = by_id.collect();
        if running.iter().any(|t| !results.contains_key(&t.call.id)) {
            return;
        }
        for t in take(running) {
            let mut r = results.remove(&t.call.id).unwrap();
            r.tool_name = t.call.name.clone();
            if r.ok {
                (s.consecutive_failures, s.last_failure_sig) = (0, None);
                if r.modified_paths.is_empty() && matches!(r.tool_name.as_str(), "write" | "edit") {
                    let facts = t.path_facts.as_ref();
                    r.modified_paths
                        .extend(facts.and_then(|f| f.relative_to_workspace.clone()));
                }
            } else {
                let sig = format!("{}:{}:{}", t.call.name, t.call.args, r.output);
                if s.last_failure_sig.as_ref() != Some(&sig) {
                    s.consecutive_failures = 0;
                }
                s.consecutive_failures += 1;
                s.last_failure_sig = Some(sig);
            }
            for path in &r.modified_paths {
                if !s.modified_paths.contains(path) {
                    s.modified_paths.push(path.clone());
                }
            }
            s.record(&mut self.effects, r);
            s.pending.hooks.extend(s.hook_rules(AfterTool, Some(&t)));
        }
        self.advance();
    }
    // Finish hooks before dispatching the next contiguous group of approved calls.
    fn advance(&mut self) {
        let s = &mut self.state;
        while let Some(r) = s.pending.hooks.pop_front() {
            if r.action_kind == RuleActionKind::Run || r.slot == BeforeStop {
                let count = s.rule_trigger_counts.entry(r.id.clone()).or_default();
                if *count >= r.max_triggers_per_run.unwrap_or(LIMIT) {
                    continue;
                }
                *count += 1;
            }
            if r.action_kind == RuleActionKind::Run {
                self.effects.push(RunRuleCommand {
                    rule_id: r.id.clone(),
                    rule_name: r.name.clone(),
                    slot: r.slot,
                    argv: r.argv.clone().unwrap(),
                    timeout_secs: r.timeout_secs.unwrap_or(TIMEOUT),
                    on_nonzero: r.on_nonzero.unwrap_or(RuleOnNonZero::FeedStderrToModel),
                });
                s.pending.command = Some(r);
                return self.beat(Acting);
            }
            self.events.push(hook(&r, None));
            let text = r.content.unwrap_or(r.description);
            if r.action_kind == RuleActionKind::Pause {
                let req = s.confirmation("rule", text);
                return self.pause(req);
            }
            s.pending.feedback.push(text);
        }
        // Policy can change while another batch, hook or confirmation is in flight.
        if take(&mut s.pending.recheck) {
            s.pending.checking = take(&mut s.pending.ready);
            return self.resolve(vec![]);
        }
        if !s.pending.ready.is_empty() {
            let n = s.pending.ready.iter().take_while(|c| c.readonly()).count();
            let mode = match n {
                0 => BatchMode::SerialWrite,
                _ => BatchMode::ParallelReadOnly,
            };
            s.pending.running = s.pending.ready.drain(..n.max(1)).collect();
            let calls = s.pending.running.clone();
            self.effects.push(RunToolBatch { mode, calls });
            return self.beat(Acting);
        }
        self.settle();
    }
    fn rule_done(&mut self, code: i32, stderr: String, ms: u64) {
        let s = &mut self.state;
        let r = s.pending.command.take().unwrap();
        self.events.push(hook(&r, Some((code, ms))));
        if code != 0 {
            let snippet: String = stderr.chars().take(2048).collect();
            let msg = format!("检查 {} 退出码 {code}：{snippet}", r.name);
            match r.on_nonzero.unwrap_or(RuleOnNonZero::FeedStderrToModel) {
                RuleOnNonZero::FeedStderrToModel => s.pending.feedback.push(msg),
                RuleOnNonZero::Pause => {
                    let req = s.confirmation("rule", msg);
                    return self.pause(req);
                }
                RuleOnNonZero::Ignore => {}
            }
        }
        self.advance();
    }
    fn settle(&mut self) {
        if self.state.phase != Settling {
            self.beat(Settling);
        }
        let s = &mut self.state;
        let again = s.pending.had_tools || !s.pending.feedback.is_empty();
        for text in take(&mut s.pending.feedback) {
            s.append(Entry::User, Some(text));
        }
        let stuck = s.consecutive_failures >= s.config.stuck_repeat_threshold.max(1);
        let steered = !s.steer_queue.is_empty();
        if steered {
            while let Some(text) = s.steer_queue.pop_front() {
                s.append(Entry::Steer, Some(text));
            }
        } else if s.pending.had_tools && stuck {
            let paths = s.paths();
            let ctx = s.policy(&paths, None);
            let interventions = evaluate_on_stuck(&ctx, s.stuck_interventions);
            let Some(h) = interventions.first() else {
                return self.finish(StopReason::Stuck);
            };
            s.pending.hooks.push_back(h.rule.clone());
            s.stuck_interventions += 1;
            s.consecutive_failures = 0;
            return self.advance();
        } else if !again {
            if !s.pending.checked_stop {
                s.pending.hooks = s.hook_rules(BeforeStop, None);
                s.pending.checked_stop = true;
                if !s.pending.hooks.is_empty() {
                    return self.advance();
                }
            }
            let Some(text) = s.follow_up_queue.pop_front() else {
                return self.finish(StopReason::Completed);
            };
            s.append(Entry::FollowUp, Some(text));
        }
        if !steered && s.turn_index >= s.config.max_turns {
            return self.finish(StopReason::MaxTurns);
        }
        s.turn_index += 1;
        s.pending = Pending::default();
        (s.length_retries, s.overflow_compacted_this_turn) = (0, false);
        self.assemble();
    }
    fn peer(&mut self, event: PeerEvent) {
        use PeerEvent::*;
        use PeerTrackStatus as Status;
        let s = &mut self.state;
        let p = s.active_peer.as_mut().unwrap();
        let id = &p.track_id;
        let status = |uncertain, known| if uncertain { Status::Uncertain } else { known };
        let (mut stop, mut confirm) = (None, None);
        match event {
            Started {
                track_id,
                peer_id,
                handoff_summary,
                handoff_dir,
            } if track_id == *id && peer_id == p.peer_id => {
                (p.handoff_summary, p.handoff_dir) = (handoff_summary, handoff_dir);
            }
            Progress {
                track_id,
                message,
                files_touched,
                files_planned,
            } if track_id == *id => {
                p.progress_text = message;
                (p.files_touched, p.files_planned) = (files_touched, files_planned);
            }
            OutputChunk { track_id, text } if track_id == *id => p.logs.push(text),
            ConfirmRequested { track_id, req, .. }
                if track_id == *id && s.pending_confirm.is_none() =>
            {
                p.status = Status::NeedsConfirm;
                p.pending_confirm_label = Some(req.title.clone());
                confirm = Some(req);
            }
            Completed {
                track_id,
                summary,
                usage,
            } if track_id == *id => {
                p.progress_text = summary;
                p.usage = usage;
                p.status = Status::Done;
                stop = Some(StopReason::Completed);
            }
            Failed {
                track_id,
                error,
                uncertain,
            } if track_id == *id => {
                p.progress_text = error.clone();
                p.status = status(uncertain, Status::Done);
                stop = Some(StopReason::Error(error));
            }
            Cancelled {
                track_id,
                uncertain,
            } if track_id == *id => {
                p.status = status(uncertain, Status::Cancelled);
                stop = Some(StopReason::Cancelled);
            }
            _ => return,
        }
        if stop.is_some() {
            p.pending_confirm_label = None;
        }
        self.events.push(LoopEvent::PeerTrack(p.clone()));
        if let Some(req) = confirm {
            self.pause(req);
        } else if let Some(reason) = stop {
            let track = s.active_peer.take().unwrap();
            s.pending_confirm = None;
            if reason == StopReason::Completed {
                let summary = track.progress_text.clone();
                s.append(Entry::Assistant, Some(summary)).peer_track = Some(track);
                s.pending.checked_stop = true;
                return self.settle();
            }
            self.beat(Settling);
            self.finish(reason);
        }
    }
}
impl LoopState {
    fn confirmation(&self, name: &str, reason: String) -> ConfirmRequest {
        let session_id = self.config.session_id.clone();
        with_defaults! {
            ConfirmRequest {
                id: format!("{session_id}-{}", self.step_index), session_id,
                tool_name: name.into(), title: format!("确认 {name}"), args_json: "{}".into(),
                trust_mode: self.config.trust_mode, reason,
            }
            default { command_or_path, is_high_impact, is_config_write, can_upgrade_to_workspace }
        }
    }
    fn skip(&mut self, effects: &mut Vec<Effect>, reason: String) {
        let t = self.pending.checking.pop_front().unwrap();
        let skipped = ToolExecutionResult {
            call_id: t.call.id,
            tool_name: t.call.name,
            skipped: true,
            output: format!("已跳过：{reason}"),
            ..Default::default()
        };
        self.record(effects, skipped);
    }
    fn record(&mut self, effects: &mut Vec<Effect>, r: ToolResultNote) {
        let entry = self.append(Entry::ToolResult, None);
        (entry.call_id, entry.tool_name) = (Some(r.call_id.clone()), Some(r.tool_name.clone()));
        (entry.ok, entry.duration_ms) = (Some(r.ok), Some(r.duration_ms));
        (entry.output, entry.blob) = (Some(r.output.clone()), r.blob.clone());
        effects.push(RecordToolResult(r));
    }
}
