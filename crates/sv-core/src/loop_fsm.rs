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
pub use sv_types::tools::ToolExecutionResult;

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
    Steer(String),
    Cancel,
}
#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    CompactContext {
        prompt: WirePrompt,
    },
    StreamModel {
        prompt: WirePrompt,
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
    CompleteTurn {
        reason: StopReason,
    },
}
#[derive(Debug, Clone, PartialEq)]
pub enum LoopEvent {
    Beat(LoopBeat),
    Context(ContextSnapshot),
    Hook(HookApplied),
    Notice(String),
}
#[derive(Debug)]
pub struct StepOutput {
    pub state: LoopState,
    /// Commit this range of lineage in order before starting any further effect.
    pub append: std::ops::Range<usize>,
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
    /// One user entry owns all model rounds through the terminal beat.
    pub turn_index: u32,
    round: u32,
    pub step_index: u32,
    pub sticky_prefix: Option<StickyPrefix>,
    pub last_snapshot: Option<ContextSnapshot>,
    pub compaction_summary: Option<String>,
    pub compacted_up_to_id: Option<String>,
    pub overflow_compacted_this_turn: bool,
    pub length_retries: u32,
    pub steer_queue: VecDeque<String>,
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
    pending: Pending,
}
impl LoopState {
    pub fn new(config: LoopConfig) -> Self {
        with_defaults! {
            Self { config, phase: Idle, stage: LoopStage::Assemble, }
            default {
                turn_index, round, step_index, sticky_prefix, last_snapshot, compaction_summary,
                compacted_up_to_id, overflow_compacted_this_turn, length_retries,
                steer_queue, lineage, notes, rules, project_hash,
                trusted_project, modified_paths, rule_trigger_counts, stuck_interventions,
                consecutive_failures, last_failure_sig, pending_confirm, pending,
            }
        }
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
    pub fn assign_id(&mut self, index: usize, id: String) {
        let old = std::mem::replace(&mut self.lineage[index].id, id.clone());
        if self.pending.cut.as_ref() == Some(&old) {
            self.pending.cut = Some(id);
        }
    }
    fn tail(&self) -> &[SessionEntry] {
        let start = self
            .compacted_up_to_id
            .as_deref()
            .and_then(|id| cut_index(&self.lineage, id));
        &self.lineage[start.unwrap_or(0)..]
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
        argv: r.argv.clone(),
        exit_code: run.map(|x| x.0),
        duration_ms: run.map(|x| x.1),
    })
}

pub fn step(state: LoopState, input: LoopInput) -> StepOutput {
    let start = match &input {
        LoopInput::StartTurn { lineage, .. } if state.phase == Idle => lineage.len(),
        _ => state.lineage.len(),
    };
    let mut out = with_defaults! { StepOutput { state, } default { effects, events, append } };
    out.apply(input);
    out.append = start..out.state.lineage.len();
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
        let idle = s.phase == Idle;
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
                let users = s.lineage.iter().filter(|e| e.entry_type == Entry::User);
                s.turn_index = 1 + users.count() as u32;
                s.round = 1;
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
            Cancel if !idle && s.phase != Done => {
                self.finish(StopReason::Cancelled);
            }
            Steer(text) if !idle && s.phase != Done => s.steer_queue.push_back(text),
            CompactionDone { summary } if s.phase == Compacting => {
                if let Some(prefix) = &mut s.sticky_prefix {
                    prefix.epoch = None;
                }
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
                if decision == ConfirmDecision::Cancel {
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
            lineage: &s.lineage,
            compaction_summary: s.compaction_summary.as_deref(),
            compacted_up_to_id: s.compacted_up_to_id.as_deref(),
            sticky_prefix: s.sticky_prefix.as_ref(),
            previous_snapshot: s.last_snapshot.as_ref(),
            last_usage: last.and_then(|e| e.usage.as_ref()),
            limit_tokens: s.config.context_limit_tokens,
            compact_threshold_ratio: s.config.compact_threshold_ratio,
        });
        s.last_snapshot = Some(view.snapshot.clone());
        s.sticky_prefix = Some(view.sticky_prefix);
        self.events.push(LoopEvent::Context(view.snapshot));
        if view.needs_compaction && !compacted && !s.overflow_compacted_this_turn {
            return self.compact();
        }
        s.pending.context = view.entry_context;
        self.beat(Reasoning);
        self.effects.push(StreamModel {
            prompt: view.wire_prompt,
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
        s.pending.cut = Some(plan.compacted_up_to_id);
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
                s.append(Entry::Feedback, Some(msg.into()));
                return self.assemble();
            }
            _ => {}
        }
        let calls = &m.tool_calls;
        let mut ids = HashSet::with_capacity(calls.len());
        if calls.iter().any(|c| c.id.is_empty() || !ids.insert(&c.id)) {
            return self.finish(StopReason::Error("工具调用编号无效".into()));
        }
        let mut context = take(&mut s.pending.context);
        context.cached_tokens = m.usage.as_ref().and_then(|u| u.cached_read).unwrap_or(0);
        let entry = s.append(Entry::Assistant, Some(m.text));
        (entry.context, entry.usage, entry.thought) = (Some(context), m.usage, m.thought);
        if calls.is_empty() {
            return self.settle();
        }
        entry.tool_calls = Some(calls.clone());
        s.pending.had_tools = true;
        let mut requests = Vec::new();
        for call in m.tool_calls {
            let tool = with_defaults! { ApprovedToolCall { call, } default { path_facts, edited } };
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
            let mut req = s.confirmation(&t.call.name, String::new());
            match evaluate_tool_call(&s.policy(&s.paths(), Some(t))) {
                Allow if t.valid(s.config.has_workspace) => {
                    let next = s.pending.checking.pop_front().unwrap();
                    s.pending.ready.push_back(next);
                    continue;
                }
                Skip { rule_id } => {
                    s.skip(format!("规则 {rule_id} 已跳过"));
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
            req.call_id = Some(t.call.id.clone());
            req.args_json = t.call.args.to_string();
            req.command_or_path = t.target().into();
            return self.pause(req);
        }
        self.advance();
    }
    fn confirm(&mut self, mut req: ConfirmRequest, act: ConfirmDecision, facts: Option<PathFacts>) {
        use serde_json::{from_str, Value::Object};
        use ConfirmDecision::{Approve, EditAndApprove};
        let s = &mut self.state;
        let t = &mut s.pending.checking[0];
        match act {
            EditAndApprove { edited_args_json } => {
                let Ok(args @ Object(_)) = from_str(&edited_args_json) else {
                    req.reason = "参数必须是有效的 JSON 对象".into();
                    return self.pause(req);
                };
                t.call.args = args;
                t.edited = true;
            }
            Approve { .. } if facts.is_some() && facts != t.path_facts => {}
            Approve { upgrade_trust_mode } => {
                let t = &s.pending.checking[0];
                let can_upgrade = match evaluate_tool_call(&s.policy(&s.paths(), Some(t))) {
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
                s.skip(reason);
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
                let write = tools::access(&r.tool_name) == Some(tools::Access::Write);
                if write && r.modified_paths.is_empty() {
                    let facts = t.path_facts.as_ref();
                    let path = facts.and_then(|f| f.relative_to_workspace.clone());
                    r.modified_paths.extend(path);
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
            s.pending.hooks.extend(s.hook_rules(AfterTool, Some(&t)));
            s.record(r, t.edited.then_some(t.call));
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
            s.append(Entry::Feedback, Some(text));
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
            return self.finish(StopReason::Completed);
        }
        if !steered && s.round >= s.config.max_turns {
            return self.finish(StopReason::MaxTurns);
        }
        s.round += 1;
        s.pending = Pending::default();
        (s.length_retries, s.overflow_compacted_this_turn) = (0, false);
        self.assemble();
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
            default { command_or_path, call_id, is_high_impact, is_config_write, can_upgrade_to_workspace }
        }
    }
    fn skip(&mut self, reason: String) {
        let call = self.pending.checking.pop_front().unwrap().call;
        let e = self.append(Entry::ToolResult, None);
        (e.call_id, e.tool_name) = (Some(call.id), Some(call.name));
        (e.skipped, e.ok, e.duration_ms) = (Some(true), Some(false), Some(0));
        e.output = Some(format!("已跳过：{reason}"));
    }
    fn record(&mut self, r: ToolExecutionResult, edited: Option<ToolCallItem>) {
        let entry = self.append(Entry::ToolResult, None);
        (entry.call_id, entry.tool_name) = (Some(r.call_id), Some(r.tool_name));
        (entry.ok, entry.duration_ms) = (Some(r.ok), Some(r.duration_ms));
        if let Some(identity) = r.identity {
            (entry.id, entry.ts) = identity;
        }
        (entry.changes, entry.summary) = (r.changes, r.summary);
        (entry.output, entry.blob) = (Some(r.output), r.blob);
        (entry.skipped, entry.executed_call) = (Some(false), edited);
    }
}
