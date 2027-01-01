use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use sv_core::rules::parse_rule_toml;
use sv_daemon::{
    keychain::{BoundSecret, MemorySecretBackend},
    ChannelPrivilege::*,
    DaemonError, EffectExecutor, LiveRuntimePort, LlmPort, Result, RuntimePort,
};
use sv_llm::{FinishReason as Finish, LlmError, LlmMessage, LlmRequest, LlmStreamEvent as Event, ProviderProfile};
use sv_runtime::{storage::SessionStore, RuleRunOutput, RuleRunSpec, ToolDispatchRequest, ToolExecution};
use sv_types::{Command::*, *};
use tokio::{
    sync::{broadcast, mpsc, watch, Barrier},
    time::{advance, timeout},
};

const KEY: &str = "local-test-fixture-key";
const WAIT: Duration = Duration::from_secs(10);
type Stream = mpsc::Sender<Event>;
type Failures = Arc<Mutex<VecDeque<LlmError>>>;
struct Model(mpsc::UnboundedSender<(LlmRequest, Stream)>, Failures);

impl LlmPort for Model {
    async fn stream_chat(
        &self,
        profile: ProviderProfile,
        request: LlmRequest,
        _: BoundSecret,
        output: Stream,
    ) -> Result<()> {
        if request.model == "model-b" {
            assert_eq!(profile.base_url, "https://second.invalid:8443/v1");
        } else {
            assert_eq!(profile.base_url, "https://fixture.invalid:8443/v1");
        }
        let failure = self.1.lock().unwrap().pop_front();
        self.0.send((request, output)).unwrap();
        failure.map_or(Ok(()), |e| Err(e.into()))
    }
}

struct Runtime {
    live: LiveRuntimePort,
    overlap: Barrier,
    order: Arc<Mutex<Vec<String>>>,
}
impl RuntimePort for Runtime {
    fn storage(&self) -> &SessionStore {
        self.live.storage()
    }
    async fn dispatch_tool(
        &self,
        req: ToolDispatchRequest<'_>,
        cancel: Option<watch::Receiver<bool>>,
        chunk: impl FnMut(&str) + Send,
    ) -> Result<ToolExecution> {
        assert!(cancel.is_some());
        assert_eq!(req.byok_secrets, [KEY]);
        let id = req.call.id.clone();
        self.order.lock().unwrap().push(format!("start {id}"));
        if matches!(id.as_str(), "r1" | "r2") {
            self.overlap.wait().await;
        }
        let result = self.live.dispatch_tool(req, cancel, chunk).await;
        self.order.lock().unwrap().push(format!("end {id}"));
        result
    }
    async fn run_rule_command(
        &self,
        spec: RuleRunSpec<'_>,
        cancel: Option<watch::Receiver<bool>>,
    ) -> Result<RuleRunOutput> {
        assert!(spec.timeout <= Duration::from_secs(30));
        assert_eq!(spec.byok_secrets, [KEY]);
        assert!(cancel.is_some());
        if spec.argv == ["cancel-in-runtime"] {
            // No CancelRun in the command queue to mask a misreported completion.
            return Ok(RuleRunOutput { cancelled: true, ..Default::default() });
        }
        self.live.run_rule_command(spec, cancel).await
    }
}

struct Desk {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    home: PathBuf,
    exec: Arc<EffectExecutor<Model, Runtime, MemorySecretBackend>>,
    requests: mpsc::UnboundedReceiver<(LlmRequest, Stream)>,
    events: broadcast::Receiver<(u64, ServerEvent)>,
    order: Arc<Mutex<Vec<String>>>,
    failures: Failures,
    id: String,
}
impl Desk {
    async fn new(mode: TrustMode) -> Self {
        Self::with_setup(mode, |_, _| {}).await
    }
    async fn with_setup(mode: TrustMode, setup: impl FnOnce(&std::path::Path, &std::path::Path)) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let root = tmp.path().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("providers.toml"), "[providers.deepseek]\nbase_url='https://fixture.invalid:8443/v1'")
            .unwrap();
        setup(&home, &root);
        let (tx, requests) = mpsc::unbounded_channel();
        let order = Arc::new(Mutex::new(vec![]));
        let failures = Failures::default();
        let runtime =
            Runtime { live: LiveRuntimePort(SessionStore::new(&home)), overlap: Barrier::new(2), order: order.clone() };
        let exec =
            EffectExecutor::new(&home, Model(tx, failures.clone()), runtime, MemorySecretBackend::default()).unwrap();
        let cmd = |cmd| exec.dispatch(PrivilegedStdio, cmd);
        cmd(KeychainSet {
            provider: "deepseek".into(),
            api_key: KEY.into(),
            allowed_host: "fixture.invalid:8443".into(),
        })
        .await
        .unwrap();
        let row = cmd(CreateSession { workspace: Some(root.to_str().unwrap().into()) }).await.unwrap().result;
        let id = row["id"].as_str().unwrap().to_string();
        cmd(SetTrustMode { session_id: id.clone(), mode, scope: TrustScope::Session }).await.unwrap();
        let events = exec.events();
        Self { _tmp: tmp, root, home, exec, requests, events, order, failures, id }
    }
    async fn call(&self, cmd: Command) -> Value {
        self.exec.dispatch(PrivilegedStdio, cmd).await.unwrap().result
    }
    async fn start(&self) {
        self.call(SendMessage {
            session_id: self.id.clone(), text: "开始".into(), attachments: None, expected: None
        })
        .await;
    }
    async fn next(&mut self) -> (LlmRequest, Stream) {
        timeout(WAIT, self.requests.recv()).await.expect("model not requested").unwrap()
    }
    async fn event(&mut self) -> ServerEvent {
        timeout(WAIT, self.events.recv()).await.unwrap().unwrap().1
    }
    async fn confirm(&mut self) -> ConfirmRequest {
        loop {
            if let ServerEvent::ConfirmNeeded { req, .. } = self.event().await {
                return req;
            }
        }
    }
    async fn replay(&self, after_entry_id: Option<String>) -> Vec<ServerEvent> {
        self.exec.dispatch(ExternalIpc, Subscribe { session_id: self.id.clone(), after_entry_id }).await.unwrap().events
    }
    async fn entries(&self) -> Vec<SessionEntry> {
        serde_json::from_value(self.call(OpenSession { session_id: self.id.clone() }).await).unwrap()
    }
    async fn finish(&mut self) -> (LoopBeat, Vec<HookApplied>) {
        let mut hooks = vec![];
        loop {
            match self.event().await {
                ServerEvent::HookApplied { hook, .. } => hooks.push(hook),
                ServerEvent::LoopBeat { session_id, beat } if beat.state == LoopBeatKind::Done => {
                    let rows = self.call(ListSessions).await;
                    let row = rows.as_array().unwrap().iter().find(|r| r["id"] == session_id).unwrap();
                    assert_eq!(row["active"], false);
                    return (beat, hooks);
                }
                _ => {}
            }
        }
    }
    async fn rule(&self, text: &str) {
        let rule = parse_rule_toml(text, RuleScope::Global, None).unwrap();
        self.call(SaveRule { rule }).await;
    }
}

fn tool(id: &str, name: &str, args: Value) -> ToolCallItem {
    ToolCallItem { id: id.into(), name: name.into(), args }
}
fn done(finish_reason: Finish, tool_calls: Vec<ToolCallItem>) -> Event {
    Event::Done { finish_reason, tool_calls, truncated_tool_calls: false, assembled_thought: None, usage: None }
}
async fn answer(tx: Stream, text: &str, calls: Vec<ToolCallItem>) {
    if !text.is_empty() {
        tx.send(Event::TextDelta(text.into())).await.unwrap();
    }
    let reason = if calls.is_empty() { Finish::Stop } else { Finish::ToolCalls };
    tx.send(done(reason, calls)).await.unwrap();
}

#[tokio::test]
async fn reads_overlap_and_writes_are_serial_and_paired_in_call_order() {
    let mut d = Desk::new(TrustMode::Workspace).await;
    fs::write(d.root.join("data"), "start").unwrap();
    d.start().await;
    let (req, tx) = d.next().await;
    assert!(req.system[0].text.contains("相对工作区路径"));
    assert_eq!(
        req.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
        ["read", "write", "edit", "grep", "find", "exec"]
    );
    answer(
        tx,
        "",
        vec![
            tool("r1", "read", json!({"path":"data"})),
            tool("r2", "read", json!({"path":"data"})),
            tool("w1", "write", json!({"path":"data","text":"first"})),
            tool("w2", "edit", json!({"path":"data","old":"first","new":"last"})),
        ],
    )
    .await;
    let (req, tx) = d.next().await;
    let ids: Vec<_> = req
        .messages
        .iter()
        .filter_map(|m| match m {
            LlmMessage::ToolResult { id, .. } => Some(id.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(ids, ["r1", "r2", "w1", "w2"]);
    answer(tx, "完成", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
    let log = d.order.lock().unwrap();
    assert!(log[..2].iter().all(|x| x.starts_with("start r")));
    assert_eq!(log[4..], ["start w1", "end w1", "start w2", "end w2"]);
    assert_eq!(fs::read_to_string(d.root.join("data")).unwrap(), "last");
}

fn assert_cached_prefix(before: &LlmRequest, after: &LlmRequest) {
    assert_eq!(before.system.len(), after.system.len());
    for (a, b) in before.system.iter().zip(&after.system) {
        assert_eq!(a.cacheable, b.cacheable);
        assert_eq!(a.text.as_bytes(), b.text.as_bytes());
    }
    let config = sv_llm::ProvidersConfig::default();
    let messages = |req| sv_llm::build_request(&config.providers["deepseek"], req).unwrap().body["messages"].take();
    let (a, b) = (messages(before), messages(after));
    let prior = a.as_array().unwrap();
    let next = b.as_array().unwrap();
    assert!(!prior.is_empty() && next.len() > prior.len());
    assert_eq!(serde_json::to_vec(prior).unwrap(), serde_json::to_vec(&next[..prior.len()]).unwrap());
}

#[tokio::test]
async fn sticky_prefix_usage_thought_and_rule_deltas_survive_turns() {
    let mut d = Desk::new(TrustMode::Ask).await;
    let notes = |s: &str| SetNotes { session_id: d.id.clone(), notes: vec![s.into()] };
    d.call(notes("原备忘")).await;
    d.start().await;
    let (first, tx) = d.next().await;
    let thought = ThoughtBlock {
        summary: Some("核对".into()),
        opaque: Some(OpaqueThought {
            wire: "openai_chat:deepseek".into(),
            kind: "reasoning_content".into(),
            payload: "opaque".into(),
        }),
    };
    let usage = TokenUsage { input: 64, output: 5, cached_read: Some(2), cached_write: None };
    tx.send(Event::Done {
        assembled_thought: Some(thought.clone()),
        usage: Some(usage.clone()),
        finish_reason: Finish::Stop,
        tool_calls: vec![],
        truncated_tool_calls: false,
    })
    .await
    .unwrap();
    d.finish().await;
    let e = d.entries().await.pop().unwrap();
    assert_eq!(e.usage, Some(usage));
    let first_context = e.context.unwrap();
    assert_eq!(first_context.cached_tokens, 2);
    assert_eq!(first_context.limit_tokens, Some(128_000));
    assert_eq!(first_context.rules_preview.unwrap(), ["原备忘"]);
    assert_eq!(e.thought, Some(thought.clone()));
    d.start().await;
    let (second, tx) = d.next().await;
    assert_eq!(first.system.len(), 2);
    assert!(first.system.iter().all(|s| s.cacheable));
    assert_cached_prefix(&first, &second);
    assert!(matches!(&second.messages[..], [
        LlmMessage::User(_), LlmMessage::Assistant { thought: Some(t), .. }, LlmMessage::User(_)
    ] if t == &thought));
    answer(tx, "已核对", vec![]).await;
    let (beat, _) = d.finish().await;
    assert_eq!(beat.rationale, None);
    assert_eq!(beat.turn_index, 2);
    let entries = d.entries().await;
    let turns: Vec<_> = entries.iter().filter_map(|e| e.turn_index).collect();
    assert_eq!(turns, [1, 1, 2, 2]);

    d.call(SetNotes { session_id: d.id.clone(), notes: vec!["新备忘".into()] }).await;
    d.rule(
        "id='tip'\nname='提示'\nenabled=true\nslot='before_prompt'\n[action]\nkind='add_context'\ncontent='提示内容'",
    )
    .await;
    d.start().await;
    let (third, tx) = d.next().await;
    assert_cached_prefix(&second, &third);
    let delta = "更新规则 tip：提示内容\n让 AI 记住（移除）：原备忘\n让 AI 记住（新增）：新备忘";
    assert!(matches!(&third.messages[second.messages.len()..], [
        LlmMessage::Assistant { text, .. }, LlmMessage::User(update), LlmMessage::User(prompt)
    ] if text == "已核对" && update == delta && prompt == "开始"));
    answer(tx, "完成", vec![]).await;
    assert_eq!(d.finish().await.1[0].kind, HookKind::Hint);
    assert_eq!(d.entries().await.last().unwrap().hook_applied.as_ref().unwrap()[0].rule_id, "tip");
    d.start().await;
    let (fourth, tx) = d.next().await;
    assert_cached_prefix(&third, &fourth);
    assert!(matches!(&fourth.messages[third.messages.len()..], [
        LlmMessage::Assistant { text, .. }, LlmMessage::User(prompt)
    ] if text == "完成" && prompt == "开始"));
    answer(tx, "收到", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
}

#[tokio::test]
async fn truncated_batches_are_never_dispatched_and_overflow_compacts_once() {
    let mut d = Desk::new(TrustMode::Trust).await;
    d.start().await;
    for truncated in [false, true] {
        let (_, tx) = d.next().await;
        let call = tool("bad", "write", json!({"path":"unsafe","text":"x"}));
        let mut event = done(if truncated { Finish::ToolCalls } else { Finish::Length }, vec![call]);
        if let Event::Done { truncated_tool_calls, .. } = &mut event {
            *truncated_tool_calls = truncated;
        }
        tx.send(event).await.unwrap();
    }
    let (retry, tx) = d.next().await;
    assert!(matches!(retry.messages.last(),Some(LlmMessage::User(s)) if s.contains("截断")));
    assert!(!d.root.join("unsafe").exists());
    assert!(d.order.lock().unwrap().is_empty());
    let overflow = || done(Finish::Other("context_length_exceeded".into()), vec![]);
    tx.send(overflow()).await.unwrap();
    let (compact, tx) = d.next().await;
    assert!(compact.tools.is_empty());
    assert!(matches!(compact.messages.last(),Some(LlmMessage::User(s)) if s.contains("精简")));
    answer(tx, "摘要", vec![]).await;
    let (retry, tx) = d.next().await;
    assert!(retry.system.iter().any(|s| s.text.contains("此前摘要：摘要") && !s.cacheable));
    tx.send(overflow()).await.unwrap();
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("上下文超出上限"));
    assert!(d.requests.is_empty());
    assert!(d.entries().await.iter().all(|e| e.tool_calls.is_none()));
}

fn busy(wait: Duration) -> LlmError {
    LlmError::Busy { status: Some(429), retry_after: Some(wait) }
}

#[tokio::test]
async fn busy_provider_is_retried_visibly_with_the_same_request() {
    let mut d = Desk::new(TrustMode::Ask).await;
    let brief = Duration::from_millis(5);
    d.failures.lock().unwrap().extend([busy(brief), busy(brief)]);
    d.start().await;
    let (first, _) = d.next().await;
    let (second, _) = d.next().await;
    let (third, tx) = d.next().await;
    let profile = &sv_llm::ProvidersConfig::default().providers["deepseek"];
    let body = |r| sv_llm::build_request(profile, r).unwrap().body;
    assert_eq!(body(&first), body(&second));
    assert_eq!(body(&first), body(&third));
    answer(tx, "好了", vec![]).await;
    let mut headlines = vec![];
    loop {
        if let ServerEvent::LoopBeat { beat, .. } = d.event().await {
            if beat.state == LoopBeatKind::Done {
                assert_eq!(beat.rationale, None);
                break;
            }
            headlines.push(beat.headline);
        }
    }
    let retries = headlines.iter().filter(|h| h.contains("后重试")).count();
    assert_eq!(retries, 2, "{headlines:?}");
    assert_eq!(d.entries().await.last().unwrap().text.as_deref(), Some("好了"));
}

#[tokio::test]
async fn retries_stop_at_the_limit_a_long_wait_or_a_lasting_error() {
    let brief = Duration::from_millis(1);
    for (failures, requests, text) in [
        (vec![busy(brief); 5], 4, "模型服务限流或暂时不可用（HTTP 429），请稍后再试"),
        (vec![busy(Duration::from_secs(61))], 1, "模型服务限流或暂时不可用（HTTP 429），请稍后再试"),
        (vec![LlmError::QuotaExceeded], 1, "模型服务额度已用完，请检查余额或套餐"),
        (vec![LlmError::ConnectTimeout], 1, "连接或等待首字节超时"),
    ] {
        let mut d = Desk::new(TrustMode::Ask).await;
        d.failures.lock().unwrap().extend(failures);
        d.start().await;
        assert_eq!(d.finish().await.0.rationale.as_deref(), Some(text));
        assert_eq!(d.requests.len(), requests, "{text}");
    }
}

#[tokio::test]
async fn waiting_to_retry_can_be_cancelled() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.failures.lock().unwrap().push_back(busy(Duration::from_secs(50)));
    d.start().await;
    d.next().await;
    d.call(CancelRun { session_id: d.id.clone() }).await;
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("已取消"));
    assert!(d.requests.is_empty());
}

#[tokio::test]
async fn provider_overflow_error_compacts_and_continues() {
    let mut d = Desk::new(TrustMode::Ask).await;
    fs::write(d.root.join("data"), "x").unwrap();
    d.start().await;
    let (_, tx) = d.next().await;
    d.failures.lock().unwrap().push_back(LlmError::ContextOverflow);
    answer(tx, "", vec![tool("r", "read", json!({"path":"data"}))]).await;
    d.next().await;
    let (compact, tx) = d.next().await;
    assert!(matches!(compact.messages.last(),Some(LlmMessage::User(s)) if s.contains("精简")));
    answer(tx, "摘要", vec![]).await;
    let (_, tx) = d.next().await;
    answer(tx, "完成", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
}

#[tokio::test]
async fn malformed_tool_call_is_reported_to_the_model_then_gives_up() {
    let mut d = Desk::new(TrustMode::Trust).await;
    d.failures.lock().unwrap().extend(vec![LlmError::InvalidToolCall; 3]);
    d.start().await;
    d.next().await;
    for _ in 0..2 {
        let (retry, _) = d.next().await;
        assert!(matches!(retry.messages.last(),Some(LlmMessage::User(s)) if s.contains("有效的 JSON")));
    }
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("工具连续失败"));
    assert!(d.order.lock().unwrap().is_empty());
}

#[tokio::test]
async fn changed_provider_port_blocks_compaction_before_the_next_stream() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (_, tx) = d.next().await;
    fs::write(d.home.join("providers.toml"), "[providers.deepseek]\nbase_url='https://fixture.invalid:9443/v1'")
        .unwrap();
    tx.send(done(Finish::Other("context_overflow".into()), vec![])).await.unwrap();
    assert!(d.finish().await.0.rationale.is_some());
    assert!(d.requests.is_empty());
}

#[tokio::test(start_paused = true)]
async fn coalescing_steer_live_notes_replay_and_skip() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (first, tx) = d.next().await;
    let mut live = d.exec.events();
    for s in ["半", "句"] {
        tx.send(Event::TextDelta(s.into())).await.unwrap();
    }
    tokio::task::yield_now().await;
    advance(Duration::from_millis(29)).await;
    tokio::task::yield_now().await;
    assert!(live.is_empty());
    advance(Duration::from_millis(1)).await;
    tokio::task::yield_now().await;
    assert!(
        matches!(live.try_recv().unwrap().1,ServerEvent::Delta{delta:StreamDelta::TextDelta{chunk,..},..} if chunk=="半句")
    );
    d.call(Steer { session_id: d.id.clone(), text: "纠偏".into() }).await;
    d.call(SetNotes { session_id: d.id.clone(), notes: vec!["实时备忘".into()] }).await;
    let replay = d.replay(None).await;
    let [disk @ .., ServerEvent::Delta { delta: StreamDelta::TextDelta { chunk, .. }, .. }] = &replay[..] else {
        panic!("{replay:?}")
    };
    assert_eq!(chunk, "半句");
    assert!(disk.iter().all(|e| matches!(e, ServerEvent::Delta { delta: StreamDelta::EntryAdded { .. }, .. })));
    answer(tx, "", vec![]).await;
    let (steered, tx) = d.next().await;
    assert_cached_prefix(&first, &steered);
    assert!(matches!(&steered.messages[first.messages.len()..], [
        LlmMessage::Assistant { text, .. }, LlmMessage::User(update), LlmMessage::User(steer)
    ] if text == "半句" && update == "让 AI 记住（新增）：实时备忘" && steer == "纠偏"));
    let mut live = d.exec.events();
    answer(tx, "", vec![tool("skip", "write", json!({"path":"x","text":"no"}))]).await;
    let req = loop {
        if let ServerEvent::ConfirmNeeded { req, .. } = live.recv().await.unwrap().1 {
            break req;
        }
    };
    assert!(matches!(d.replay(None).await.last(),Some(ServerEvent::ConfirmNeeded{req:q,..}) if q==&req));
    let skip = ResolveConfirm { id: req.id, decision: ConfirmDecision::Skip { reason: "保留原样".into() } };
    assert!(matches!(d.exec.dispatch(ExternalIpc, skip.clone()).await, Err(DaemonError::PermissionDenied)));
    d.call(skip).await;
    let (r, tx) = d.next().await;
    assert!(matches!(r.messages.last(),Some(LlmMessage::ToolResult{output,..}) if output.contains("保留原样")));
    answer(tx, "已跳过", vec![]).await;
    d.finish().await;
    let entries = d.entries().await;
    let result = entries.iter().find(|e| e.call_id.as_deref() == Some("skip")).unwrap();
    assert_eq!(result.ok, Some(false));
    assert_eq!(result.skipped, Some(true));
    assert!(result.executed_call.is_none());
    assert_ne!(result.interrupted, Some(true));
    assert!(!d.root.join("x").exists());
}

#[tokio::test]
async fn live_trust_mode_applies_mid_stream_and_config_cannot_upgrade() {
    let mut d = Desk::new(TrustMode::Trust).await;
    d.start().await;
    let (_, tx) = d.next().await;
    d.call(SetTrustMode { session_id: d.id.clone(), mode: TrustMode::Ask, scope: TrustScope::Session }).await;
    answer(
        tx,
        "",
        vec![
            tool("1", "write", json!({"path":"a","text":"one"})),
            tool("2", "write", json!({"path":".starvessel/b","text":"two"})),
        ],
    )
    .await;
    let a = d.confirm().await;
    assert_eq!(a.can_upgrade_to_workspace, Some(true));
    d.call(ResolveConfirm {
        id: a.id,
        decision: ConfirmDecision::Approve { upgrade_trust_mode: Some(TrustMode::Trust) },
    })
    .await;
    let b = d.confirm().await;
    assert_eq!(b.is_config_write, Some(true));
    d.call(ResolveConfirm {
        id: b.id,
        decision: ConfirmDecision::Approve { upgrade_trust_mode: Some(TrustMode::Workspace) },
    })
    .await;
    let (_, tx) = d.next().await;
    assert_eq!(d.call(ListSessions).await[0]["trustMode"], "ask");
    answer(tx, "", vec![tool("3", "write", json!({"path":"c","text":"three"}))]).await;
    let c = d.confirm().await;
    d.call(ResolveConfirm {
        id: c.id,
        decision: ConfirmDecision::Approve { upgrade_trust_mode: Some(TrustMode::Workspace) },
    })
    .await;
    let (_, tx) = d.next().await;
    answer(tx, "好", vec![]).await;
    d.finish().await;
    assert_eq!(d.call(ListSessions).await[0]["trustMode"], "workspace");
}

#[tokio::test]
async fn save_rule_rechecks_paused_and_streaming_writes_without_upgrading_trust() {
    use sv_daemon::config::{ProjectTrust, RuleLoader, TrustedProjects};
    let mut d = Desk::with_setup(TrustMode::Ask, |home, root| {
        let other = root.join("src").canonicalize().unwrap();
        let dir = other.join(".starvessel/rules");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("local.toml"),
            "id='local'\nname='项目保护'\nenabled=true\nslot='before_tool'\n\
             [when]\npath_glob='local.txt'\n[action]\nkind='skip'",
        )
        .unwrap();
        let hash = RuleLoader::load(home, &other).unwrap().workspace_rules_sha256;
        let mut trusted = TrustedProjects::load(home).unwrap();
        let state = sv_core::rules::TrustedProjectState { workspace_sha256: Some(hash), ..Default::default() };
        trusted.0.insert(other.to_str().unwrap().into(), ProjectTrust(state));
        trusted.save(home).unwrap();
        fs::rename(dir.join("local.toml"), dir.join("local.bak")).unwrap();
    })
    .await;
    let write = || tool("w", "write", json!({"path":"report.txt","text":"blocked"}));
    d.start().await;
    answer(d.next().await.1, "", vec![write()]).await;
    let req = d.confirm().await;
    assert_eq!(req.can_upgrade_to_workspace, Some(true));

    let other = d.root.join("src");
    let row = d.call(CreateSession { workspace: Some(other.to_str().unwrap().into()) }).await;
    let session_id = row["id"].as_str().unwrap().to_owned();
    d.call(SendMessage { session_id, text: "另一个工作区".into(), attachments: None, expected: None }).await;
    let (_, streaming) = d.next().await;
    // Restore the hash-confirmed project rule while this workspace is streaming.
    let dir = other.join(".starvessel/rules");
    fs::rename(dir.join("local.bak"), dir.join("local.toml")).unwrap();
    d.rule(
        "id='protect'\nname='保护报告'\nenabled=true\nslot='before_tool'\n\
         [when]\ntool_name='write'\npath_glob='report.txt'\n[action]\nkind='skip'",
    )
    .await;
    d.call(ResolveConfirm {
        id: req.id,
        decision: ConfirmDecision::Approve { upgrade_trust_mode: Some(TrustMode::Workspace) },
    })
    .await;
    let skipped = |req: &LlmRequest, call: &str, rule: &str| {
        req.messages.iter().any(|m| {
            matches!(m,
            LlmMessage::ToolResult { id, output, .. } if id == call && output.contains(rule))
        })
    };
    let (paused, tx) = d.next().await;
    assert!(skipped(&paused, "w", "protect"));
    answer(tx, "已跳过", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
    let rows = d.call(ListSessions).await;
    let row = rows.as_array().unwrap().iter().find(|r| r["id"] == d.id).unwrap();
    assert_eq!(row["trustMode"], "ask");

    let local = tool("p", "write", json!({"path":"local.txt","text":"blocked"}));
    answer(streaming, "", vec![local, write()]).await;
    let (other_req, tx) = d.next().await;
    assert!(skipped(&other_req, "w", "protect"));
    assert!(skipped(&other_req, "p", "local"));
    answer(tx, "已跳过", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
    assert!(d.order.lock().unwrap().is_empty());
    assert!(!d.root.join("report.txt").exists() && !other.join("report.txt").exists());
}

fn edit_approval(req: &ConfirmRequest, args: Value) -> Command {
    ResolveConfirm {
        id: req.id.clone(),
        decision: ConfirmDecision::EditAndApprove { edited_args_json: args.to_string() },
    }
}

#[tokio::test]
async fn rule_pause_rejects_edits_and_keeps_the_confirmation_pending() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.rule("id='pause'\nname='收尾'\nenabled=true\nslot='before_stop'\n[action]\nkind='pause'").await;
    d.start().await;
    answer(d.next().await.1, "完成", vec![]).await;
    let req = d.confirm().await;
    assert_eq!(req.tool_name, "rule");
    let edit = edit_approval(&req, json!({"path":"src"}));
    assert!(matches!(d.exec.dispatch(PrivilegedStdio, edit).await, Err(DaemonError::Invalid)));
    d.call(ResolveConfirm { id: req.id, decision: ConfirmDecision::Approve { upgrade_trust_mode: None } }).await;
    assert_eq!(d.finish().await.0.rationale, None);
}

#[tokio::test]
async fn edited_exec_rechecks_the_command_and_preserves_pending_on_invalid_input() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "", vec![tool("cmd", "exec", json!({"command":"echo hello"}))]).await;
    let original = d.confirm().await;
    assert_eq!(original.call_id.as_deref(), Some("cmd"));
    for invalid in [json!([]), json!({"path":"other"}), json!({"command":"  "}), json!({"command":42})] {
        let edit = edit_approval(&original, invalid);
        assert!(matches!(d.exec.dispatch(PrivilegedStdio, edit).await, Err(DaemonError::Invalid)));
    }
    assert!(matches!(d.replay(None).await.last(), Some(ServerEvent::ConfirmNeeded { req, .. }) if req == &original));
    d.call(edit_approval(&original, json!({"command":"echo ~/.ssh/id_rsa"}))).await;
    let updated = d.confirm().await;
    assert_eq!(updated.call_id, original.call_id);
    assert_ne!(updated.id, original.id);
    assert_eq!(updated.command_or_path, "echo ~/.ssh/id_rsa");
    assert_eq!(updated.is_high_impact, Some(true));
    assert_eq!(updated.can_upgrade_to_workspace, Some(false));
    d.call(ResolveConfirm { id: updated.id, decision: ConfirmDecision::Cancel }).await;
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("已取消"));
    assert!(d.order.lock().unwrap().is_empty());
}

#[tokio::test]
async fn edited_exec_preserves_the_proposal_and_the_executed_command_on_reopen() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "", vec![tool("cmd", "exec", json!({"command":"echo proposed"}))]).await;
    let req = d.confirm().await;
    d.call(edit_approval(&req, json!({"command":"echo revised"}))).await;
    let updated = d.confirm().await;
    assert_eq!(updated.command_or_path, "echo revised");
    d.call(ResolveConfirm { id: updated.id, decision: ConfirmDecision::Approve { upgrade_trust_mode: None } }).await;
    let (request, tx) = d.next().await;
    assert!(
        matches!(request.messages.last(), Some(LlmMessage::ToolResult { output, .. }) if output.contains("revised"))
    );
    answer(tx, "完成", vec![]).await;
    assert_eq!(d.finish().await.0.rationale, None);
    let entries = d.entries().await;
    let result = entries.iter().find(|e| e.call_id.as_deref() == Some("cmd")).unwrap();
    let proposal = entries.iter().find(|e| Some(&e.id) == result.parent.as_ref()).unwrap();
    assert_eq!(proposal.tool_calls.as_ref().unwrap()[0].args["command"], "echo proposed");
    assert_eq!(result.executed_call.as_ref().unwrap().args["command"], "echo revised");
    assert_eq!(result.skipped, Some(false));
    assert_eq!(result.ok, Some(true));
}

#[tokio::test]
async fn edited_search_defaults_only_an_omitted_path_to_the_workspace() {
    let mut d = Desk::new(TrustMode::Ask).await;
    fs::write(d.root.join("note.txt"), "needle").unwrap();
    d.rule("id='src'\nname='核对'\nenabled=true\nslot='before_tool'\n[when]\npath_glob='src'\n[action]\nkind='ask'")
        .await;
    for (name, args) in [("grep", json!({"pattern":"needle"})), ("find", json!({"glob":"*.txt"}))] {
        d.start().await;
        let mut original = args.clone();
        original["path"] = json!("src");
        answer(d.next().await.1, "", vec![tool(name, name, original)]).await;
        let req = d.confirm().await;
        assert_eq!(req.command_or_path, "src");
        for path in [json!(""), json!("  "), Value::Null, json!(42)] {
            let mut invalid = args.clone();
            invalid["path"] = path;
            let edit = edit_approval(&req, invalid);
            assert!(matches!(d.exec.dispatch(PrivilegedStdio, edit).await, Err(DaemonError::Invalid)));
        }
        d.call(edit_approval(&req, args.clone())).await;
        let (request, tx) = d.next().await;
        assert!(
            matches!(request.messages.last(), Some(LlmMessage::ToolResult { output, .. }) if output.contains("note.txt"))
        );
        answer(tx, "完成", vec![]).await;
        assert_eq!(d.finish().await.0.rationale, None);
        let entries = d.entries().await;
        let result = entries.iter().find(|e| e.call_id.as_deref() == Some(name)).unwrap();
        assert_eq!(result.executed_call.as_ref().unwrap().args, args);
        let proposal = entries.iter().find(|e| Some(&e.id) == result.parent.as_ref()).unwrap();
        assert_eq!(proposal.tool_calls.as_ref().unwrap()[0].args["path"], "src");
    }
}

#[cfg(unix)]
fn executable(path: &std::path::Path, contents: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, contents).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn edit_check_repair_external_exec_undo() {
    let mut d = Desk::new(TrustMode::Workspace).await;
    let lib = d.root.join("src/lib.rs");
    fs::write(&lib, "initial\n").unwrap();
    let checker = d.home.join("cargo-check");
    executable(
        &checker,
        r#"#!/bin/sh
set -eu
test "$1" = check
echo x >> .checks
if grep -q broken src/lib.rs; then
    printf 'E0001 %05000d never-in-prompt' 0 >&2
    exit 7
fi
grep -q fixed src/lib.rs
"#,
    );
    d.rule(&format!(
        r#"id="check"
name="编译检查"
slot="before_stop"
enabled=true
[when]
modified_glob="**/*.rs"
max_triggers_per_run=2
[action]
kind="run"
argv=["{}","check"]
on_nonzero="feed_stderr_to_model"
"#,
        checker.display()
    ))
    .await;
    d.start().await;
    let turn = d.entries().await.last().unwrap().id.clone();
    let edit = |id: &str, old: &str, new: &str| tool(id, "edit", json!({"path":"src/lib.rs","old":old,"new":new}));
    answer(d.next().await.1, "", vec![edit("a", "initial", "broken")]).await;
    answer(d.next().await.1, "请检查", vec![]).await;
    let (feedback, tx) = d.next().await;
    let Some(LlmMessage::User(msg)) = feedback.messages.last() else { panic!("missing check feedback") };
    assert!(msg.contains("退出码 7") && msg.contains("E0001"));
    assert!(msg.len() < 2200 && !msg.contains("never-in-prompt"));
    answer(tx, "", vec![edit("b", "broken", "fixed")]).await;
    answer(d.next().await.1, "修复完毕", vec![]).await;
    let (beat, hooks) = d.finish().await;
    assert!(beat.rationale.is_none());
    assert_eq!(
        hooks.iter().map(|h| (h.kind, h.exit_code)).collect::<Vec<_>>(),
        [(HookKind::Run, Some(7)), (HookKind::Run, Some(0))]
    );
    assert_eq!(fs::read_to_string(d.root.join(".checks")).unwrap(), "x\nx\n");
    assert_eq!(fs::read_to_string(&lib).unwrap(), "fixed\n");
    let entries = d.entries().await;
    let recorded: Vec<_> = entries.iter().flat_map(|e| e.hook_applied.iter().flatten()).collect();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].exit_code, Some(7));
    assert_eq!(recorded[1].exit_code, Some(0));
    assert_eq!(recorded[1].argv.as_ref().unwrap()[1], "check");
    let edits: Vec<_> = entries.iter().filter(|e| e.entry_type == SessionEntryType::ToolResult).collect();
    assert_eq!(edits.len(), 2);
    for e in &edits {
        assert_eq!(e.ok, Some(true));
        assert_eq!(e.skipped, Some(false));
        assert!(e.executed_call.is_none());
        assert!(e.duration_ms.is_some() && e.summary.is_some());
        let change = &e.changes.as_ref().unwrap()[0];
        assert_eq!(change.path, "src/lib.rs");
        assert_eq!((change.added, change.removed, change.source), (1, 1, FileChangeSource::StarVessel));
        assert!(change.diff_preview.as_ref().unwrap().contains("broken"));
    }
    d.start().await;
    let external = d.entries().await.last().unwrap().id.clone();
    answer(d.next().await.1, "", vec![tool("external", "exec", json!({"command":"echo external > other.txt"}))]).await;
    answer(d.next().await.1, "完成", vec![]).await;
    d.finish().await;
    let undo = |turn_entry_id| UndoTurn { session_id: d.id.clone(), turn_entry_id };
    assert_eq!(d.call(undo(turn)).await, json!({"restoredFiles":["src/lib.rs"],"skippedExternal":[]}));
    assert_eq!(d.call(undo(external)).await, json!({"restoredFiles":[],"skippedExternal":["other.txt"]}));
    assert_eq!(fs::read_to_string(&lib).unwrap(), "initial\n");
    assert_eq!(fs::read_to_string(d.root.join("other.txt")).unwrap(), "external\n");
    d.call(ForkSession { session_id: d.id.clone(), from_entry_id: edits[0].id.clone() }).await;
    assert!(d.entries().await.iter().all(|e| e.hook_applied.is_none()));
}

#[test]
fn cli_only_exposes_daemon_and_restricted_controls() {
    let sv = || std::process::Command::new(env!("CARGO_BIN_EXE_sv"));
    let out = sv().arg("--help").output().unwrap();
    assert!(out.status.success());
    let help = String::from_utf8(out.stdout).unwrap();
    let commands: Vec<_> = help.lines().filter_map(|l| l.split_whitespace().next()).collect();
    for command in ["daemon", "inspect", "steer", "cancel"] {
        assert!(commands.contains(&command), "{help}");
    }
    assert!(!commands.contains(&"run"));
    assert!(!sv().args(["run", "--help"]).output().unwrap().status.success());
}

#[tokio::test]
async fn one_turn_undo_restores_only_owned_changes_and_preserves_exec_output() {
    let mut d = Desk::new(TrustMode::Workspace).await;
    fs::write(d.root.join("src/lib.rs"), "before").unwrap();
    d.start().await;
    let turn_entry_id = d.entries().await.pop().unwrap().id;
    answer(
        d.next().await.1,
        "",
        vec![
            tool("own", "edit", json!({"path":"src/lib.rs","old":"before","new":"after"})),
            tool("ext", "exec", json!({"command":"echo changed > external.txt"})),
        ],
    )
    .await;
    answer(d.next().await.1, "完成", vec![]).await;
    d.finish().await;
    let entries = d.entries().await;
    let external = entries.iter().find(|e| e.call_id.as_deref() == Some("ext")).unwrap();
    assert_eq!(external.changes.as_ref().unwrap()[0].source, FileChangeSource::ExternalExec);
    let report = d.call(UndoTurn { session_id: d.id.clone(), turn_entry_id }).await;
    assert_eq!(report, json!({"restoredFiles":["src/lib.rs"],"skippedExternal":["external.txt"]}));
    assert_eq!(fs::read_to_string(d.root.join("src/lib.rs")).unwrap(), "before");
    assert!(d.root.join("external.txt").is_file());
}

#[tokio::test]
async fn cancel_during_confirmation_and_compaction_releases_the_session() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "", vec![tool("stop", "write", json!({"path":"x","text":"x"}))]).await;
    let req = d.confirm().await;
    d.call(CancelRun { session_id: d.id.clone() }).await;
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("已取消"));
    let late = ResolveConfirm { id: req.id, decision: ConfirmDecision::Approve { upgrade_trust_mode: None } };
    assert!(matches!(d.exec.dispatch(PrivilegedStdio, late).await, Err(DaemonError::NotFound)));
    assert!(!d.root.join("x").exists());
    assert!(d.entries().await.last().unwrap().uncertain.unwrap());
    d.start().await;
    d.next().await.1.send(done(Finish::Other("context_overflow".into()), vec![])).await.unwrap();
    let (summary, tx) = d.next().await;
    assert!(summary.tools.is_empty());
    d.call(CancelRun { session_id: d.id.clone() }).await;
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("已取消"));
    assert!(tx.is_closed());
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_a_running_stop_rule_does_not_report_an_exit_or_retry() {
    let mut d = Desk::new(TrustMode::Ask).await;
    let checker = d.home.join("long-check");
    executable(&checker, "#!/bin/sh\necho ready > started\nexec sleep 60\n");
    d.rule(&format!(
        "id='check'\nname='检查'\nenabled=true\nslot='before_stop'\n[action]\nkind='run'\nargv=['{}']",
        checker.display()
    ))
    .await;
    d.start().await;
    answer(d.next().await.1, "完成", vec![]).await;
    timeout(WAIT, async {
        while !d.root.join("started").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    d.call(CancelRun { session_id: d.id.clone() }).await;
    let (beat, hooks) = d.finish().await;
    assert_eq!(beat.rationale.as_deref(), Some("已取消"));
    assert!(hooks.is_empty() && d.requests.is_empty());
}

#[tokio::test]
async fn runtime_rule_cancellation_alone_stops_without_a_failure_hook() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.rule(
        "id='check'\nname='检查'\nenabled=true\nslot='before_stop'\n\
         [action]\nkind='run'\nargv=['cancel-in-runtime']\non_nonzero='ignore'",
    )
    .await;
    d.start().await;
    answer(d.next().await.1, "完成", vec![]).await;
    let (beat, hooks) = d.finish().await;
    assert!(hooks.is_empty(), "{hooks:?}");
    assert_eq!(beat.rationale.as_deref(), Some("已取消"));
    assert!(d.requests.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_running_exec_waits_for_external_scan_and_prevents_later_writes() {
    let mut d = Desk::new(TrustMode::Trust).await;
    d.start().await;
    answer(
        d.next().await.1,
        "",
        vec![
            tool("long", "exec", json!({"command":"echo x > started; echo ready; sleep 60"})),
            tool("later", "write", json!({"path":"wrong","text":"wrong"})),
        ],
    )
    .await;
    loop {
        if matches!(d.event().await,ServerEvent::Delta{delta:StreamDelta::TextDelta{chunk,..},..} if chunk.contains("ready"))
        {
            break;
        }
    }
    d.call(Steer { session_id: d.id.clone(), text: "未发插话".into() }).await;
    d.call(Steer { session_id: d.id.clone(), text: "第二条未发插话".into() }).await;
    d.call(CancelRun { session_id: d.id.clone() }).await;
    assert_eq!(d.finish().await.0.rationale.as_deref(), Some("已取消"));
    let entries = d.entries().await;
    let queued: Vec<_> = entries.iter().filter(|e| e.queued_kind.is_some()).collect();
    assert_eq!(queued.len(), 2);
    assert!(queued.iter().all(|e| e.interrupted == Some(false)));
    let result = entries.iter().find(|e| e.call_id.as_deref() == Some("long")).unwrap();
    assert_eq!(result.ok, Some(false));
    assert_eq!(result.changes.as_ref().unwrap()[0].path, "started");
    assert!(!d.root.join("wrong").exists());
    assert!(d.requests.is_empty());
}

#[tokio::test]
async fn losing_the_workspace_updates_capabilities_without_rewriting_the_prefix() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (first, tx) = d.next().await;
    answer(tx, "你好", vec![]).await;
    d.finish().await;

    fs::rename(&d.root, d.root.with_file_name("moved")).unwrap();
    d.start().await;
    let (second, tx) = d.next().await;
    assert!(second.tools.is_empty());
    assert_cached_prefix(&first, &second);
    assert!(matches!(&second.messages[..], [
        _, LlmMessage::Assistant { .. }, LlmMessage::User(update), LlmMessage::User(_)
    ] if update.contains("纯对话") && update.contains("本地工具")));
    answer(tx, "请先绑定目录", vec![]).await;
    d.finish().await;
}

#[tokio::test]
async fn live_llm_streams_http_sse_with_bound_authority_and_no_workspace_tools() {
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };
    const MARKUP: &str = r#"我来看看。<invoke name="Bash"><parameter name="command">ls -la</parameter></invoke>"#;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut r = BufReader::new(stream);
        let (mut len, mut auth) = (0, false);
        loop {
            let mut line = String::new();
            assert_ne!(r.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                match k.to_lowercase().as_str() {
                    "content-length" => len = v.trim().parse().unwrap(),
                    "authorization" => auth = v.trim() == format!("Bearer {KEY}"),
                    _ => {}
                }
            }
        }
        assert!(auth);
        let mut body = vec![0; len];
        r.read_exact(&mut body).await.unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["stream"], true);
        assert_eq!(body["model"], "deepseek-flash");
        assert!(body.get("tools").is_none());
        assert!(body.get("tool_choice").is_none());
        assert_eq!(body["messages"][0]["role"], "system");
        let system = body["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("纯对话") && system.contains("本地工具") && system.contains("绑定目录"));
        assert!(system.contains("请勿模拟工具调用"));
        assert!(!system.contains("相对工作区路径"));
        let frame = json!({"choices":[{"delta":{"content":MARKUP},"finish_reason":"stop"}]});
        let sse = format!("data: {frame}\n\ndata: [DONE]\n\n");
        let header =
            format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n", sse.len());
        r.get_mut().write_all(format!("{header}{sse}").as_bytes()).await.unwrap();
    });
    let home = tempfile::tempdir().unwrap();
    fs::write(home.path().join("providers.toml"), format!("[providers.deepseek]\nbase_url='http://{host}/v1'"))
        .unwrap();
    let llm = sv_daemon::LiveLlmPort(sv_llm::LlmClient::new().unwrap());
    let exec = EffectExecutor::new(
        home.path(),
        llm,
        LiveRuntimePort(SessionStore::new(home.path())),
        MemorySecretBackend::default(),
    )
    .unwrap();
    let send = |cmd| exec.dispatch(PrivilegedStdio, cmd);
    send(KeychainSet { provider: "deepseek".into(), api_key: KEY.into(), allowed_host: host }).await.unwrap();
    let row = send(CreateSession { workspace: None }).await.unwrap().result;
    let session_id = row["id"].as_str().unwrap().to_owned();
    let mut events = exec.events();
    send(SendMessage {
        session_id: session_id.clone(),
        text: "看看目录下的文件".into(),
        attachments: None,
        expected: None,
    })
    .await
    .unwrap();
    timeout(WAIT, server).await.unwrap().unwrap();
    let mut text = String::new();
    loop {
        match timeout(WAIT, events.recv()).await.unwrap().unwrap().1 {
            ServerEvent::Delta { delta: StreamDelta::TextDelta { chunk, .. }, .. } => text.push_str(&chunk),
            ServerEvent::LoopBeat { beat, .. } if beat.state == LoopBeatKind::Done => break,
            _ => {}
        }
    }
    assert_eq!(text, MARKUP);
    let history = send(OpenSession { session_id }).await.unwrap().result;
    assert_eq!(history.as_array().unwrap().len(), 3);
    assert!(history[2].get("tool_calls").is_none());
    assert_eq!(history[1]["provider"], "deepseek");
    assert_eq!(history[1]["model"], "deepseek-flash");
    assert_eq!(history[2]["text"], text);
    assert!(!history.to_string().contains(KEY));
}

#[tokio::test]
async fn model_selection_pins_each_tool_round_and_rejects_stale_sends() {
    let mut d = Desk::new(TrustMode::Workspace).await;
    let session_id = d.id.clone();
    let target = ModelTarget { provider: "deepseek".into(), model: "deepseek-v4-pro".into() };
    let change = SetSessionModel { session_id: session_id.clone(), target: Some(target.clone()) };
    for cmd in [ListModelOptions, change.clone()] {
        assert!(matches!(d.exec.dispatch(ExternalIpc, cmd).await, Err(DaemonError::PermissionDenied)));
    }
    let options = d.call(ListModelOptions).await;
    assert!(!options.to_string().contains(KEY));
    assert_eq!(options["default"]["model"], "deepseek-flash");
    let other = d.call(CreateSession { workspace: None }).await;
    assert_eq!(d.call(change.clone()).await, json!(target));
    let rows = d.call(ListSessions).await;
    assert_eq!(rows.as_array().unwrap().iter().find(|r| r["id"] == other["id"]).unwrap()["model"], "deepseek-flash");
    let stale = SendMessage {
        session_id: session_id.clone(),
        text: "stale".into(),
        attachments: None,
        expected: Some(serde_json::from_value(options["default"].clone()).unwrap()),
    };
    assert!(d.exec.dispatch(PrivilegedStdio, stale).await.is_err());
    assert_eq!(d.entries().await.len(), 1);
    fs::write(d.root.join("data"), "ok").unwrap();
    d.start().await;
    let (req, tx) = d.next().await;
    assert_eq!(req.model, target.model);
    assert!(matches!(d.exec.dispatch(PrivilegedStdio, change).await, Err(DaemonError::Busy)));
    answer(tx, "", vec![tool("read", "read", json!({"path":"data"}))]).await;
    let (req, tx) = d.next().await;
    assert_eq!(req.model, target.model);
    answer(tx, "ok", vec![]).await;
    d.finish().await;
    assert_eq!(d.entries().await[1].model.as_ref(), Some(&target.model));
    fs::write(d.home.join("providers.toml"), "[providers.deepseek]\nbase_url='https://changed.invalid'").unwrap();
    assert!(matches!(
        d.exec.dispatch(PrivilegedStdio, SetSessionModel { session_id, target: None }).await,
        Err(DaemonError::HostMismatch)
    ));
}

impl Desk {
    async fn restart(&mut self) {
        let (tx, rx) = mpsc::unbounded_channel();
        let rt = Runtime {
            live: LiveRuntimePort(SessionStore::new(&self.home)),
            overlap: Barrier::new(2),
            order: self.order.clone(),
        };
        self.exec =
            EffectExecutor::new(&self.home, Model(tx, self.failures.clone()), rt, MemorySecretBackend::default())
                .unwrap();
        self.events = self.exec.events();
        self.requests = rx;
        self.call(KeychainSet {
            provider: "deepseek".into(),
            api_key: KEY.into(),
            allowed_host: "fixture.invalid:8443".into(),
        })
        .await;
    }
    async fn check_next(&mut self, prior: &LlmRequest) {
        self.start().await;
        let (next, tx) = self.next().await;
        assert_cached_prefix(prior, &next);
        answer(tx, "结束", vec![]).await;
        self.finish().await;
    }
}

#[tokio::test]
async fn history_multiple_steers_replay_in_consumption_order() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (_, tx) = d.next().await;
    d.call(Steer { session_id: d.id.clone(), text: "第一条".into() }).await;
    d.call(Steer { session_id: d.id.clone(), text: "纠偏".into() }).await;
    answer(tx, "第一步", vec![]).await;
    let (last, tx) = d.next().await;
    assert!(
        matches!(&last.messages[..], [.., LlmMessage::User(a), LlmMessage::User(b)] if a == "第一条" && b == "纠偏")
    );
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    d.check_next(&last).await;
    let entries = d.entries().await;
    d.call(ForkSession { session_id: d.id.clone(), from_entry_id: entries[1].id.clone() }).await;
    assert!(!d.entries().await.iter().any(|e| e.queued_kind.is_some()));
}

#[tokio::test]
async fn history_steer_waits_for_confirmation_and_paired_tool_result() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "", vec![tool("w", "write", json!({"path":"x","text":"x"}))]).await;
    let req = d.confirm().await;
    d.call(Steer { session_id: d.id.clone(), text: "后续".into() }).await;
    d.call(ResolveConfirm { id: req.id, decision: ConfirmDecision::Skip { reason: "暂缓".into() } }).await;
    let (last, tx) = d.next().await;
    assert!(matches!(&last.messages[..], [.., LlmMessage::ToolResult { .. }, LlmMessage::User(s)] if s == "后续"));
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    d.check_next(&last).await;
}

#[tokio::test]
async fn history_feedback_survives_reload_without_new_user_turn() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.rule("id='hint'\nname='检查'\nenabled=true\nslot='before_stop'\n[when]\nmax_triggers_per_run=1\n[action]\nkind='continue_with_hint'\ncontent='请复核'").await;
    d.start().await;
    let (_, tx) = d.next().await;
    d.failures.lock().unwrap().push_back(LlmError::InvalidToolCall);
    tx.send(done(Finish::Length, vec![])).await.unwrap();
    d.next().await;
    answer(d.next().await.1, "初稿", vec![]).await;
    let (last, tx) = d.next().await;
    assert!(last.messages.iter().any(|m| matches!(m,LlmMessage::User(s) if s.contains("请复核"))));
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    assert_eq!(d.entries().await.iter().filter(|e| e.entry_type == SessionEntryType::User).count(), 1);
    d.start().await;
    let (next, tx) = d.next().await;
    assert_cached_prefix(&last, &next);
    answer(tx, "再检查", vec![]).await;
    answer(d.next().await.1, "通过", vec![]).await;
    d.finish().await;
}

async fn compressed() -> (Desk, LlmRequest) {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (_, tx) = d.next().await;
    for text in ["切点", "尾部"] {
        d.call(Steer { session_id: d.id.clone(), text: text.into() }).await;
    }
    answer(tx, "原始回答", vec![]).await;
    d.next().await.1.send(done(Finish::Other("context_overflow".into()), vec![])).await.unwrap();
    let (summary, tx) = d.next().await;
    assert!(matches!(&summary.messages[2],LlmMessage::User(s) if s=="切点"));
    answer(tx, "仅有的摘要", vec![]).await;
    let (last, tx) = d.next().await;
    assert_eq!(last.messages.len(), 1);
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    (d, last)
}

#[tokio::test]
async fn history_cut_on_steer_excludes_old_messages() {
    let (mut d, last) = compressed().await;
    d.check_next(&last).await;
}

#[tokio::test]
async fn history_restart_restores_summary_and_prefix() {
    let (mut d, last) = compressed().await;
    d.restart().await;
    d.check_next(&last).await;
}

#[tokio::test]
async fn history_fork_does_not_inherit_summary() {
    let (mut d, _) = compressed().await;
    let entries = d.entries().await;
    d.call(ForkSession { session_id: d.id.clone(), from_entry_id: entries[1].id.clone() }).await;
    d.restart().await;
    d.start().await;
    let (next, tx) = d.next().await;
    assert!(next.system.iter().all(|s| !s.text.contains("仅有的摘要")));
    assert_eq!(next.messages.len(), 2);
    answer(tx, "分叉", vec![]).await;
    d.finish().await;
}

#[tokio::test]
async fn history_cancel_retains_unconsumed_inputs_off_chain() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let _stream = d.next().await;
    d.call(Steer { session_id: d.id.clone(), text: "未发插话".into() }).await;
    d.call(Steer { session_id: d.id.clone(), text: "第二条未发插话".into() }).await;
    let file = d.home.join(format!("sessions/{}.jsonl", d.id));
    let before = fs::read(&file).unwrap();
    d.call(CancelRun { session_id: d.id.clone() }).await;
    d.finish().await;
    for crashed in [false, true] {
        if crashed {
            fs::write(&file, &before).unwrap();
        }
        d.restart().await;
        let entries = d.entries().await;
        let queued: Vec<_> = entries.iter().filter(|e| e.queued_kind.is_some()).collect();
        assert_eq!(queued.len(), 2);
        assert!(queued.iter().all(|e| e.entry_type == SessionEntryType::Meta && e.interrupted == Some(crashed)));
        assert_eq!(queued[0].text.as_deref(), Some("未发插话"));
        assert_eq!(queued[1].text.as_deref(), Some("第二条未发插话"));
        let hits = d.call(SearchSessions { query: "第二条未发插话".into() }).await;
        assert_eq!(hits.as_array().unwrap().len(), 1);
        assert_eq!(hits[0]["entryId"], queued[1].id);
        d.start().await;
        let (next, tx) = d.next().await;
        assert!(!next.messages.iter().any(|m| matches!(m,LlmMessage::User(s) if s.contains("未发"))));
        answer(tx, "结束", vec![]).await;
        d.finish().await;
        assert!(d.requests.is_empty());
    }
}

#[tokio::test]
async fn history_checkpoint_restores_frozen_notes_and_rejects_missing_cut() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    let (_, tx) = d.next().await;
    d.call(SetNotes { session_id: d.id.clone(), notes: vec!["记住甲".into()] }).await;
    d.call(Steer { session_id: d.id.clone(), text: "继续".into() }).await;
    answer(tx, "初稿", vec![]).await;
    let (prior, tx) = d.next().await;
    answer(tx, "已完成", vec![]).await;
    d.finish().await;
    d.restart().await;
    d.check_next(&prior).await;
    let (mut d, _) = compressed().await;
    let file = d.home.join(format!("sessions/{}.jsonl", d.id));
    let mut content = String::new();
    for line in fs::read_to_string(&file).unwrap().lines() {
        let mut entry: SessionEntry = serde_json::from_str(line).unwrap();
        if let Some(c) = &mut entry.checkpoint {
            if c.compacted_up_to_id.is_some() {
                c.compacted_up_to_id = Some("e_deadbeef".into());
            }
        }
        content.push_str(&serde_json::to_string(&entry).unwrap());
        content.push('\n');
    }
    fs::write(file, content).unwrap();
    d.restart().await;
    d.start().await;
    let (next, tx) = d.next().await;
    assert!(next.system.iter().all(|s| !s.text.contains("仅有的摘要")));
    assert!(next.messages.iter().any(|m| matches!(m,LlmMessage::User(s) if s=="切点")));
    answer(tx, "结束", vec![]).await;
    d.finish().await;
}

#[tokio::test]
async fn history_overflow_without_retained_tail_keeps_summary_in_place() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    d.next().await.1.send(done(Finish::Other("context_overflow".into()), vec![])).await.unwrap();
    answer(d.next().await.1, "小结", vec![]).await;
    let (prior, tx) = d.next().await;
    assert!(matches!(prior.messages.as_slice(),[LlmMessage::User(t)] if t.contains("小结")));
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    d.restart().await;
    d.check_next(&prior).await;
}

#[tokio::test]
async fn history_compaction_after_cancelled_tool_uses_durable_cut() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "", vec![tool("stop", "write", json!({"path":"x","text":"x"}))]).await;
    d.confirm().await;
    d.call(CancelRun { session_id: d.id.clone() }).await;
    d.finish().await;
    let before = d.entries().await;
    assert_eq!(before.last().unwrap().uncertain, Some(true));
    d.start().await;
    d.next().await.1.send(done(Finish::Other("context_overflow".into()), vec![])).await.unwrap();
    let (_, tx) = d.next().await;
    answer(tx, "已取消写入的摘要", vec![]).await;
    let (prior, tx) = d.next().await;
    assert!(prior.system.iter().any(|e| e.text.contains("已取消写入的摘要")));
    answer(tx, "完成", vec![]).await;
    d.finish().await;
    let file = fs::read_to_string(d.home.join(format!("sessions/{}.jsonl", d.id))).unwrap();
    let report = sv_core::tree::parse_jsonl(&file);
    let cut =
        report.meta_entries.iter().rev().find_map(|e| e.checkpoint.as_ref()?.compacted_up_to_id.as_ref()).unwrap();
    assert_eq!(report.tree.get(cut).unwrap().entry_type, SessionEntryType::Assistant);
    d.restart().await;
    d.check_next(&prior).await;
}

#[tokio::test]
async fn history_search_returns_one_formal_hit_per_consumed_input() {
    let mut d = Desk::new(TrustMode::Ask).await;
    let query = "相同的输入";
    d.start().await;
    let (_, tx) = d.next().await;
    d.call(Steer { session_id: d.id.clone(), text: query.into() }).await;
    d.call(Steer { session_id: d.id.clone(), text: query.into() }).await;
    answer(tx, "OK", vec![]).await;
    answer(d.next().await.1, "完成", vec![]).await;
    d.finish().await;
    let entries = d.entries().await;
    let formal: Vec<_> = entries.iter().filter(|e| e.input_id.is_some()).collect();
    assert_eq!(formal.len(), 2);
    assert_ne!(formal[0].input_id, formal[1].input_id);
    let hits = d.call(SearchSessions { query: query.into() }).await;
    assert_eq!(hits.as_array().unwrap().len(), 2);
    assert_eq!(hits[0]["entryId"], formal[0].id);
    assert_eq!(hits[1]["entryId"], formal[1].id);
    let first = SessionStore::new(&d.home).search_sessions(query, 1).unwrap();
    assert_eq!(first[0].entry_id, formal[0].id);
}

#[tokio::test]
async fn v1_legacy_delegation_and_follow_up_remain_history_only() {
    use std::io::Write;
    let mut d = Desk::new(TrustMode::Ask).await;
    let root = d.entries().await[0].id.clone();
    let file = d.home.join(format!("sessions/{}.jsonl", d.id));
    let mut out = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for entry in [
        json!({"type":"user","id":"e_00000001","parent":root,"ts":1,"text":"旧任务"}),
        json!({"type":"assistant","id":"e_00000002","parent":"e_00000001","ts":2,"text":"旧摘要",
            "peer_track":{"trackId":"e_00000001","peerId":"fixture","peerName":"助手","status":"done",
            "elapsedSecs":2,"handoffSummary":"旧任务","handoffDir":".","progressText":"已完成",
            "filesTouched":1,"filesPlanned":1,"usage":{"kind":"unknown"},"logs":["本地日志"]},
            "changes":[{"path":"peer.txt","added":1,"removed":0,"source":"external_peer"}]}),
        json!({"type":"meta","id":"e_00000003","parent":"e_00000002","ts":3,"text":"已发送","queued_kind":"follow_up"}),
        json!({"type":"follow_up","id":"e_00000004","parent":"e_00000002","ts":4,"text":"已发送","input_id":"e_00000003"}),
        json!({"type":"assistant","id":"e_00000005","parent":"e_00000004","ts":5,"text":"完成"}),
        json!({"type":"meta","id":"e_00000006","parent":"e_00000005","ts":6,"text":"未发送","queued_kind":"follow_up"}),
    ] {
        writeln!(out, "{entry}").unwrap();
    }
    drop(out);
    fs::write(d.root.join("peer.txt"), "旧文件").unwrap();
    let before = fs::read(&file).unwrap();
    d.restart().await;
    let entries = d.entries().await;
    assert_eq!(entries.len(), 6);
    assert_eq!(entries[2].peer_track.as_ref().unwrap().logs, ["本地日志"]);
    assert_eq!(entries[3].entry_type, SessionEntryType::FollowUp);
    assert_eq!(entries[5].queued_kind, Some(SessionEntryType::FollowUp));
    assert_eq!(entries[5].interrupted, Some(true));
    assert_eq!(fs::read(&file).unwrap(), before);
    let undo = d.call(UndoTurn { session_id: d.id.clone(), turn_entry_id: "e_00000001".into() }).await;
    assert_eq!(undo, json!({"restoredFiles":[],"skippedExternal":["peer.txt"]}));
    assert_eq!(fs::read_to_string(d.root.join("peer.txt")).unwrap(), "旧文件");
    assert!(d.requests.is_empty());
    d.start().await;
    let (next, tx) = d.next().await;
    assert_eq!(next.messages.iter().filter(|m| matches!(m,LlmMessage::User(text) if text=="已发送")).count(), 1);
    assert!(!next.messages.iter().any(|m| matches!(m, LlmMessage::User(s) | LlmMessage::Assistant { text:s, .. }
        if s.contains("未发送") || s.contains("本地日志"))));
    answer(tx, "继续工作", vec![]).await;
    d.finish().await;
    assert!(d.requests.is_empty());
}

#[tokio::test]
async fn idle_steer_cannot_forward_history_to_a_changed_provider() {
    let mut d = Desk::new(TrustMode::Ask).await;
    d.start().await;
    answer(d.next().await.1, "来自原服务商的历史内容", vec![]).await;
    d.finish().await;
    fs::write(
        d.home.join("providers.toml"),
        r#"
[providers.deepseek]
base_url='https://fixture.invalid:8443/v1'
[providers.second]
wire='openai_chat'
base_url='https://second.invalid:8443/v1'
"#,
    )
    .unwrap();
    let key = || KeychainSet {
        provider: "second".into(),
        api_key: "mock-second-test-key".into(),
        allowed_host: "second.invalid:8443".into(),
    };
    d.call(key()).await;
    let target = ModelTarget { provider: "second".into(), model: "model-b".into() };
    d.call(SetSessionModel { session_id: d.id.clone(), target: Some(target.clone()) }).await;
    d.call(Steer { session_id: d.id.clone(), text: "仅保留的草稿".into() }).await;
    let receipt = d.entries().await.pop().unwrap();
    assert_eq!(receipt.queued_kind, Some(SessionEntryType::Steer));
    assert_eq!(receipt.interrupted, Some(true));
    assert!(d.requests.is_empty());
    d.call(SendMessage { session_id: d.id.clone(), text: "继续".into(), attachments: None, expected: Some(target) })
        .await;
    let (next, tx) = d.next().await;
    assert_eq!(next.model, "model-b");
    assert!(!next.messages.iter().any(|m| matches!(m, LlmMessage::User(s) if s.contains("仅保留的草稿"))));
    answer(tx, "结束", vec![]).await;
    d.finish().await;
}

#[tokio::test]
async fn lan_http_requires_private_stdio_and_updates_only_the_selected_private_endpoint() {
    let d = Desk::new(TrustMode::Workspace).await;
    let file = d.home.join("providers.toml");
    // Reserved RFC 4193 prefix. No network traffic.
    let source = r#"[providers."lab.one"]
wire = "openai_chat"
base_url = "http://[fc00::]:3425/v1" # keep
[providers."lab.one".extra_body]
temperature = 0.2
[providers.ollama]
base_url = "http://[fc00::]:3425"
allow_insecure_lan_http = false # independent
[providers.deepseek]
base_url = "http://192.0.2.1"
"#;
    fs::write(&file, source).unwrap();
    let mut current = provider_option(&d, "lab.one").await;
    let local = "http://[fc00::]:3425/v1";
    assert_eq!(current.base_url, local);
    let toggle = endpoint(&current, local, true);
    assert!(matches!(d.exec.dispatch(ExternalIpc, toggle.clone()).await, Err(DaemonError::PermissionDenied)));
    for (url, enabled) in [
        ("http://192.0.2.1", true),
        ("http://api.example", false),
        ("http://localhost", true),
        ("https://api.example", true),
        ("http://127.1", false),
        ("https://user:key@api.example/v1", false),
        ("https://api.example/v1?key=private", false),
        ("https://api.example/#secret", false),
        ("https://api.example:0", false),
        ("https:api.example", false),
    ] {
        let cmd = endpoint(&current, url, enabled);
        assert!(!format!("{cmd:?}").contains(url));
        assert!(d.exec.dispatch(PrivilegedStdio, cmd).await.is_err());
    }
    assert_eq!(fs::read_to_string(&file).unwrap(), source);
    assert!(!current.allow_insecure_lan_http);
    for enabled in [true, false] {
        let saved = d.call(endpoint(&current, local, enabled)).await;
        current = provider_option(&d, "lab.one").await;
        assert_eq!(saved, json!(current));
        assert_eq!(current.allow_insecure_lan_http, enabled);
        assert!(!provider_option(&d, "ollama").await.allow_insecure_lan_http);
        let cfg = sv_llm::ProvidersConfig::load(&file).unwrap();
        assert_eq!(cfg.providers["lab.one"].validate_transport().is_ok(), enabled);
        assert_eq!(cfg.providers["lab.one"].extra_body["temperature"], 0.2);
    }
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.contains("# keep") && text.contains("false # independent"));
}

async fn provider_option(d: &Desk, id: &str) -> ModelProvider {
    let options: ModelOptions = serde_json::from_value(d.call(ListModelOptions).await).unwrap();
    options.providers.into_iter().find(|p| p.id == id).unwrap()
}

fn endpoint(expected: &ModelProvider, base_url: &str, allow_insecure_lan_http: bool) -> Command {
    SetProviderEndpoint { expected: expected.clone(), base_url: base_url.into(), allow_insecure_lan_http }
}

#[tokio::test]
async fn provider_endpoint_creates_minimal_override_and_rejects_stale_settings() {
    let d = Desk::new(TrustMode::Workspace).await;
    let file = d.home.join("providers.toml");
    fs::remove_file(&file).unwrap();
    let original = provider_option(&d, "vllm").await;
    let lan_url = "http://[fc00::]:8000/v1";
    let change = endpoint(&original, lan_url, true);
    d.call(change.clone()).await;
    let lan = provider_option(&d, "vllm").await;
    assert_eq!(lan.host, "[fc00::]:8000");
    assert!(lan.allow_insecure_lan_http);
    let text = fs::read_to_string(&file).unwrap();
    assert!(!text.contains("wire") && !text.contains("ollama"));
    assert!(d.exec.dispatch(PrivilegedStdio, change).await.is_err());
    assert_eq!(text, fs::read_to_string(&file).unwrap());
    d.call(endpoint(&lan, "https://example.org/gateway/v1", false)).await;
    let next = provider_option(&d, "vllm").await;
    assert_eq!(next.base_url, "https://example.org/gateway/v1");
    assert!(!sv_llm::ProvidersConfig::load(file).unwrap().providers["vllm"].allow_insecure_lan_http);
    assert_eq!(provider_option(&d, "ollama").await.host, "127.0.0.1:11434");
}

#[tokio::test]
async fn editing_provider_endpoint_never_rebinds_a_key() {
    let d = Desk::new(TrustMode::Workspace).await;
    let metadata = d.home.join("keychain-meta.json");
    let before = fs::read(&metadata).unwrap();
    let original = provider_option(&d, "deepseek").await;
    let select = SetSessionModel { session_id: d.id.clone(), target: None };
    d.call(endpoint(&original, "https://fixture.invalid:8443/v2", false)).await;
    d.call(select.clone()).await;
    let updated = provider_option(&d, "deepseek").await;
    d.call(endpoint(&updated, "https://fixture.invalid:9443/v2", false)).await;
    assert_eq!(before, fs::read(metadata).unwrap());
    assert!(matches!(d.exec.dispatch(PrivilegedStdio, select.clone()).await, Err(DaemonError::HostMismatch)));
    d.call(KeychainSet {
        provider: "deepseek".into(),
        api_key: KEY.into(),
        allowed_host: "fixture.invalid:9443".into(),
    })
    .await;
    d.call(select).await;
}
