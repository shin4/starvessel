use serde_json::json;
use sv_core::{
    context::{PromptMessage, WirePrompt},
    loop_fsm::{BatchMode::*, Effect::*, LoopEvent::*, *},
    rules::{parse_rule_toml, TrustedProjectState},
    tree::parse_jsonl,
};
use sv_types::{LoopBeatKind::*, RuleScope::*, SessionEntryType as Entry, TrustMode::*, *};
use LoopInput as In;

fn config(mode: TrustMode) -> LoopConfig {
    LoopConfig {
        session_id: "s".into(),
        base_system: "系统".into(),
        has_workspace: true,
        trust_mode: mode,
        ..Default::default()
    }
}

fn start(config: LoopConfig, lineage: Vec<SessionEntry>, rules: Vec<Rule>) -> StepOutput {
    step(
        LoopState::new(config),
        In::StartTurn {
            text: "请检查".into(),
            lineage,
            notes: vec!["常驻".into()],
            rules,
            project_hash: None,
            trusted_project: None,
        },
    )
}

fn begin(mode: TrustMode) -> LoopState {
    start(config(mode), vec![], vec![]).state
}

fn rule(id: &str, slot: &str, kind: &str) -> Rule {
    let action = if kind == "run" {
        "argv = [\"cargo\", \"check\", \"--quiet\"]\non_nonzero = \"feed_stderr_to_model\""
    } else {
        "content = \"提示内容\""
    };
    parse_rule_toml(
        &format!(
            r#"id = "{id}"
name = "规则 {id}"
slot = "{slot}"
enabled = true
[action]
kind = "{kind}"
{action}"#
        ),
        Global,
        None,
    )
    .unwrap()
}

fn call(id: &str, name: &str, target: &str) -> ToolCallItem {
    let args = if name == "exec" {
        json!({"command":target})
    } else {
        json!({"path":target,"text":"abc"})
    };
    ToolCallItem {
        id: id.into(),
        name: name.into(),
        args,
    }
}

fn facts(path: &str) -> PathFacts {
    PathFacts {
        requested: path.into(),
        canonical: format!("/ws/{path}"),
        relative_to_workspace: Some(path.into()),
        inside_workspace: true,
        exists: true,
        is_symlink: false,
        is_config_path: path.starts_with(".starvessel/"),
    }
}

fn resolve(o: StepOutput) -> StepOutput {
    let Some(ResolvePathFacts { requests }) = o.effects.last() else {
        panic!("{:?}", o.effects)
    };
    let facts = requests
        .iter()
        .rev()
        .map(|r| (r.call_id.clone(), facts(&r.path)))
        .collect();
    step(o.state, In::PathFactsResolved { facts })
}

fn model(s: LoopState, finish_reason: FinishReason, tool_calls: Vec<ToolCallItem>) -> StepOutput {
    step(
        s,
        In::ModelDone(ModelOutcome {
            text: "回答".into(),
            finish_reason,
            tool_calls,
            ..Default::default()
        }),
    )
}

fn tools(s: LoopState, calls: Vec<ToolCallItem>) -> StepOutput {
    model(s, FinishReason::ToolCalls, calls)
}

fn stop(s: LoopState) -> StepOutput {
    model(s, FinishReason::Stop, vec![])
}

fn command(s: LoopState) -> StepOutput {
    tools(s, vec![call("1", "exec", "cargo test")])
}

fn completed(s: LoopState, ids: &[&str], ok: bool) -> StepOutput {
    let results = ids
        .iter()
        .map(|id| ToolExecutionResult {
            call_id: (*id).into(),
            ok,
            output: if ok { "成功" } else { "错误" }.into(),
            duration_ms: 5,
            ..Default::default()
        })
        .collect();
    step(s, In::ToolBatchCompleted { results })
}

fn decide(
    s: LoopState,
    decision: ConfirmDecision,
    updated_path_facts: Option<PathFacts>,
) -> StepOutput {
    let confirm_id = s.pending_confirm.as_ref().unwrap().id.clone();
    step(
        s,
        In::ConfirmResolved {
            confirm_id,
            decision,
            updated_path_facts,
        },
    )
}

fn approve(s: LoopState, upgrade_trust_mode: Option<TrustMode>) -> StepOutput {
    decide(s, ConfirmDecision::Approve { upgrade_trust_mode }, None)
}

fn edit(s: LoopState, json: &str, updated: Option<PathFacts>) -> StepOutput {
    decide(
        s,
        ConfirmDecision::EditAndApprove {
            edited_args_json: json.into(),
        },
        updated,
    )
}

fn beats(o: &StepOutput) -> Vec<LoopBeatKind> {
    o.events
        .iter()
        .filter_map(|e| match e {
            Beat(b) => Some(b.state),
            _ => None,
        })
        .collect()
}

fn prompt(o: &StepOutput) -> &WirePrompt {
    let Some(StreamModel {
        prompt,
        context_snapshot,
        entry_context,
    }) = o.effects.last()
    else {
        panic!("{:?}", o.effects)
    };
    assert_eq!(
        entry_context.buckets.iter().sum::<u64>(),
        context_snapshot.total_tokens
    );
    assert_eq!(Some(context_snapshot), o.state.last_snapshot.as_ref());
    prompt
}

fn done(o: &StepOutput, reason: StopReason) {
    assert_eq!(o.state.phase, Done);
    assert_eq!(o.state.stage, LoopStage::Next);
    assert_eq!(o.effects.last(), Some(&CompleteTurn { reason }));
    assert!(o.state.pending_confirm.is_none());
}

fn check_batch(o: &StepOutput, expected: BatchMode, ids: &[&str]) {
    assert_eq!(o.state.phase, Acting);
    let Some(RunToolBatch { mode, calls }) = o.effects.last() else {
        panic!("{:?}", o.effects)
    };
    assert_eq!(*mode, expected);
    assert_eq!(
        calls.iter().map(|t| t.call.id.as_str()).collect::<Vec<_>>(),
        ids
    );
    for t in calls {
        if t.call.name != "exec" {
            assert_eq!(
                t.path_facts.as_ref().unwrap().requested,
                t.call.args["path"]
            );
        }
    }
}

#[test]
fn happy_path_and_before_prompt_are_observable() {
    let o = start(
        config(Ask),
        vec![],
        vec![rule("context", "before_prompt", "add_context")],
    );
    assert_eq!(beats(&o), [Assembling, Reasoning]);
    assert!(matches!(
        o.events.as_slice(),
        [
            Beat(LoopBeat {
                stage: LoopStage::Assemble,
                ..
            }),
            Hook(HookApplied {
                kind: HookKind::Hint,
                slot: RuleSlot::BeforePrompt,
                ..
            }),
            Context(_),
            Beat(LoopBeat {
                stage: LoopStage::Reason,
                ..
            })
        ]
    ));
    assert!(prompt(&o).system_segments[1].text.contains("提示内容"));
    let o = stop(o.state);
    assert_eq!(beats(&o), [Settling, Done]);
    done(&o, StopReason::Completed);
    let a = o.state.lineage.last().unwrap();
    assert_eq!(a.entry_type, Entry::Assistant);
    assert!(a.context.is_some());
    let late = stop(o.state);
    assert!(late.effects.is_empty() && late.events.is_empty());
}

fn previous() -> Vec<SessionEntry> {
    parse_jsonl(r#"{"v":1,"id":"e_00000001","ts":1,"parent":null,"type":"session_meta"}
{"id":"e_00000002","parent":"e_00000001","ts":2,"type":"user","text":"请先分析整个工作区中的历史文件"}
{"id":"e_00000003","parent":"e_00000002","ts":3,"type":"assistant","text":"分析结果和上一次操作包含多处历史内容"}
"#).tree.project_lineage("e_00000003").unwrap().entries
}

fn compacting() -> StepOutput {
    start(
        LoopConfig {
            context_limit_tokens: 10,
            ..config(Ask)
        },
        previous(),
        vec![],
    )
}

#[test]
fn preemptive_compaction_retains_recent_request_and_never_rewrites_lineage() {
    let o = compacting();
    assert_eq!(beats(&o), [Assembling, Compacting]);
    assert_eq!(o.state.stage, LoopStage::Assemble);
    let [CompactContext { prompt: p }] = o.effects.as_slice() else {
        panic!()
    };
    assert!(!p.messages.contains(&PromptMessage::User("请检查".into())));
    let before = o.state.lineage.clone();
    let o = step(
        o.state,
        In::CompactionDone {
            summary: "已分析".into(),
        },
    );
    assert_eq!(beats(&o), [Assembling, Reasoning]);
    assert_eq!(o.state.compacted_up_to_id.as_deref(), Some("e_00000003"));
    assert_eq!(o.state.lineage, before);
    assert_eq!(prompt(&o).messages, [PromptMessage::User("请检查".into())]);
    assert!(prompt(&o)
        .system_segments
        .last()
        .unwrap()
        .text
        .contains("已分析"));
    assert!(o
        .state
        .last_snapshot
        .unwrap()
        .turn_deltas
        .iter()
        .any(|d| d.tokens_delta < 0));
    let err = step(
        compacting().state,
        In::CompactionFailed {
            error: "失败".into(),
        },
    );
    done(&err, StopReason::Error("失败".into()));
}

#[test]
fn overflow_is_single_shot_even_for_a_fresh_session() {
    for history in [vec![], previous()] {
        let overflow = |s| model(s, FinishReason::ContextOverflow, vec![]);
        let o = overflow(start(config(Ask), history, vec![]).state);
        assert!(o.state.overflow_compacted_this_turn);
        assert!(matches!(o.effects.as_slice(), [CompactContext { .. }]));
        let retry = step(
            o.state,
            In::CompactionDone {
                summary: "前情".into(),
            },
        );
        assert!(!prompt(&retry).messages.is_empty());
        let second = overflow(retry.state);
        done(&second, StopReason::ContextOverflow);
        assert_eq!(second.effects.len(), 1);
    }
}

#[test]
fn length_and_partial_calls_drop_every_call_and_share_the_retry_budget() {
    let mut s = begin(Workspace);
    for attempt in 1..=3 {
        let o = step(
            s,
            In::ModelDone(ModelOutcome {
                finish_reason: if attempt == 1 {
                    FinishReason::Length
                } else {
                    FinishReason::ToolCalls
                },
                truncated_tool_calls: attempt > 1,
                tool_calls: vec![call("1", "read", "safe"), call("2", "exec", "build")],
                ..Default::default()
            }),
        );
        assert!(o.state.lineage.iter().all(|e| e.tool_calls.is_none()));
        assert_eq!(o.effects.len(), 1);
        if attempt < 3 {
            assert_eq!(beats(&o), [Assembling, Reasoning]);
            assert_eq!(o.state.length_retries, attempt);
            assert!(
                matches!(prompt(&o).messages.last(),Some(PromptMessage::User(s)) if s.contains("截断"))
            );
        } else {
            done(&o, StopReason::LengthLimit);
        }
        s = o.state;
    }
}

#[test]
fn terminal_model_failures_never_dispatch_tools() {
    for (input, expected) in [
        (FinishReason::ContentFilter, StopReason::ContentFilter),
        (
            FinishReason::Error("中断".into()),
            StopReason::Error("中断".into()),
        ),
    ] {
        let o = model(begin(Trust), input, vec![call("x", "exec", "build")]);
        done(&o, expected);
        assert_eq!(o.effects.len(), 1);
    }
}

#[test]
fn grep_and_find_default_omitted_path_to_dot_while_rejecting_explicit_empty_or_null() {
    let propose = |name: &str, args| {
        let mut tool = call("1", name, "");
        tool.args = args;
        tools(begin(Trust), vec![tool])
    };
    let invalid = |name: &str, args| {
        let o = propose(name, args);
        let o = if name == "exec" { o } else { resolve(o) };
        assert!(
            matches!(o.effects.as_slice(), [RequestConfirm(r)] if r.command_or_path.is_empty())
        );
        assert_eq!(approve(o.state, None).state.phase, Paused);
    };
    for (name, args) in [
        ("grep", json!({"pattern":"abc"})),
        ("find", json!({"glob":"*.rs"})),
    ] {
        let o = propose(name, args.clone());
        assert!(
            matches!(o.effects.as_slice(), [ResolvePathFacts { requests }] if requests[0].path == ".")
        );
        let o = resolve(o);
        assert!(
            matches!(o.effects.as_slice(), [RunToolBatch { mode: ParallelReadOnly, calls }]
            if calls[0].path_facts == Some(facts(".")))
        );
        for path in [json!(""), json!(null), json!(42)] {
            let mut explicit = args.clone();
            explicit["path"] = path;
            invalid(name, explicit);
        }
        invalid(name, json!([]));
    }
    for name in ["read", "write", "edit", "exec"] {
        invalid(name, json!({}));
    }
}

#[test]
fn batch_order_is_proposal_order_even_when_parallel_reads_finish_in_reverse() {
    let calls = [
        "read", "grep", "find", "write", "edit", "exec", "read", "exec",
    ]
    .iter()
    .enumerate()
    .map(|(i, name)| call(&i.to_string(), name, "x"))
    .collect();
    let o = tools(begin(Workspace), calls);
    assert_eq!(o.state.phase, Checking);
    assert!(matches!(&o.effects[..],[ResolvePathFacts{requests}] if requests.len()==6));
    let mut o = resolve(o);
    for (mode, ids) in [
        (ParallelReadOnly, &["0", "1", "2"][..]),
        (SerialWrite, &["3"]),
        (SerialWrite, &["4"]),
        (SerialWrite, &["5"]),
        (ParallelReadOnly, &["6"]),
        (SerialWrite, &["7"]),
    ] {
        check_batch(&o, mode, ids);
        let reversed: Vec<_> = ids.iter().copied().rev().collect();
        o = completed(o.state, &reversed, true);
        let recorded: Vec<_> = o
            .effects
            .iter()
            .filter_map(|e| match e {
                RecordToolResult(r) => Some(r.call_id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(recorded, ids);
    }
    assert_eq!(beats(&o), [Settling, Assembling, Reasoning]);
    assert_eq!(o.state.turn_index, 2);
    assert_eq!(prompt(&o).messages.len(), 10);
    assert_eq!(
        o.state
            .lineage
            .iter()
            .filter(|e| e.entry_type == Entry::ToolResult)
            .count(),
        8
    );
}

fn write(mode: TrustMode, path: &str) -> StepOutput {
    resolve(tools(begin(mode), vec![call("w", "write", path)]))
}

#[test]
fn confirmation_upgrade_is_opt_in_bounded_and_cannot_escalate_trust() {
    let o = resolve(tools(
        begin(Ask),
        vec![call("w", "write", "src/a"), call("e", "edit", "src/b")],
    ));
    assert_eq!(o.state.phase, Paused);
    assert_eq!(
        o.state
            .pending_confirm
            .as_ref()
            .unwrap()
            .can_upgrade_to_workspace,
        Some(true)
    );
    let ignored = step(
        o.state,
        In::ConfirmResolved {
            confirm_id: "stale".into(),
            decision: ConfirmDecision::Cancel,
            updated_path_facts: None,
        },
    );
    assert_eq!(ignored.state.phase, Paused);
    assert!(ignored.effects.is_empty());
    let o = approve(ignored.state, Some(Workspace));
    check_batch(&o, SerialWrite, &["w"]);
    assert_eq!(o.state.config.trust_mode, Workspace);
    check_batch(&completed(o.state, &["w"], true), SerialWrite, &["e"]);
    let o = approve(write(Ask, "src/lib.rs").state, Some(Trust));
    assert_eq!(o.state.config.trust_mode, Ask);
    for mode in [Ask, Workspace, Trust] {
        let o = write(mode, ".starvessel/config.toml");
        assert_eq!(
            o.state.pending_confirm.as_ref().unwrap().is_config_write,
            Some(true)
        );
        let approved = approve(o.state, Some(Workspace));
        assert_eq!(approved.state.config.trust_mode, mode);
        check_batch(&approved, SerialWrite, &["w"]);
    }
}

#[test]
fn plain_approve_cannot_bypass_edit_args_or_use_stale_workspace_upgrade() {
    let update = |kind| {
        let mut r = rule("guard", "before_tool", kind);
        r.path_glob = Some("a".into());
        step(
            write(Ask, "a").state,
            In::UpdateRules {
                rules: vec![r],
                project_hash: None,
                trusted_project: None,
            },
        )
        .state
    };
    let o = approve(update("edit_args"), Some(Workspace));
    assert_eq!(o.state.config.trust_mode, Ask);
    assert!(matches!(o.effects.as_slice(), [RequestConfirm(r)] if r.reason.contains("guard")));
    let o = approve(o.state, None);
    assert!(matches!(o.effects.as_slice(), [RequestConfirm(_)]));
    let o = edit(o.state, r#"{"path":"b","text":"ok"}"#, Some(facts("b")));
    check_batch(&approve(o.state, None), SerialWrite, &["w"]);

    let o = approve(update("ask"), Some(Workspace));
    check_batch(&o, SerialWrite, &["w"]);
    assert_eq!(o.state.config.trust_mode, Ask);
    let o = step(write(Ask, "a").state, In::SetTrustMode(Trust));
    let o = approve(o.state, Some(Workspace));
    check_batch(&o, SerialWrite, &["w"]);
    assert_eq!(o.state.config.trust_mode, Trust);

    let mut s = write(Ask, "a").state;
    s.config.has_workspace = false;
    let o = approve(s, Some(Workspace));
    assert!(
        matches!(o.effects.as_slice(), [RequestConfirm(r)] if r.can_upgrade_to_workspace.is_none())
    );
    assert_eq!(o.state.config.trust_mode, Ask);
}

#[test]
fn edited_file_requires_matching_facts_and_cannot_escape_even_with_trust() {
    let o = write(Trust, ".starvessel/config.toml");
    let o = edit(o.state, "{", None);
    assert_eq!(o.state.phase, Paused);
    let o = edit(o.state, r#"{"path":"link","text":"edit"}"#, None);
    assert!(matches!(&o.effects[..],[ResolvePathFacts{requests}] if requests[0].path=="link"));
    let escape = PathFacts {
        is_symlink: true,
        inside_workspace: false,
        relative_to_workspace: None,
        canonical: "/outside".into(),
        ..facts("link")
    };
    let o = step(
        o.state,
        In::PathFactsResolved {
            facts: vec![("w".into(), escape)],
        },
    );
    assert_eq!(o.state.phase, Paused);
    let o = approve(o.state, None);
    assert!(matches!(&o.effects[..], [RequestConfirm(_)]));
    let o = edit(
        o.state,
        r#"{"path":".starvessel/new","text":"x"}"#,
        Some(facts("stale")),
    );
    assert_eq!(o.state.phase, Checking);
    let o = resolve(o);
    assert_eq!(
        o.state.pending_confirm.as_ref().unwrap().is_config_write,
        Some(true)
    );
    let o = edit(
        o.state,
        r#"{"path":"safe.rs","text":"ok"}"#,
        Some(facts("safe.rs")),
    );
    check_batch(&o, SerialWrite, &["w"]);
    assert!(matches!(&o.effects[..],[RunToolBatch{calls,..}] if calls[0].call.args["text"]=="ok"));
}

#[test]
fn before_tool_edit_args_and_high_impact_commands_always_recheck() {
    let mut r = rule("edit", "before_tool", "edit_args");
    r.command_pattern = Some("cargo *".into());
    let o = command(start(config(Workspace), vec![], vec![r]).state);
    assert_eq!(o.state.phase, Paused);
    let o = edit(o.state, r#"{"command":"rm -rf dist"}"#, None);
    assert!(
        matches!(&o.effects[..],[RequestConfirm(r)] if r.is_high_impact == Some(true) && r.can_upgrade_to_workspace==Some(false))
    );
    let o = edit(o.state, r#"{"command":"echo ok"}"#, None);
    check_batch(&o, SerialWrite, &["1"]);
    let o = command(
        start(
            LoopConfig {
                has_workspace: false,
                ..config(Trust)
            },
            vec![],
            vec![],
        )
        .state,
    );
    assert_eq!(o.state.phase, Paused);
    assert_eq!(approve(o.state, None).state.phase, Paused);
}

#[test]
fn skipped_calls_pair_with_the_proposal_and_resume_without_acting() {
    let mut r = rule("skip", "before_tool", "skip");
    r.tool_name = Some("read".into());
    let o = start(config(Ask), vec![], vec![r]);
    let o = resolve(tools(
        o.state,
        vec![call("r", "read", "a"), call("w", "edit", "b")],
    ));
    assert!(
        matches!(&o.effects[..],[RecordToolResult(a),RequestConfirm(_)] if a.skipped && a.call_id=="r")
    );
    let o = decide(
        o.state,
        ConfirmDecision::Skip {
            reason: "暂缓".into(),
        },
        None,
    );
    assert_eq!(beats(&o), [Settling, Assembling, Reasoning]);
    assert!(
        matches!(&o.effects[..],[RecordToolResult(b),StreamModel{..}] if b.skipped && b.output.contains("暂缓"))
    );
    assert!(matches!(
        prompt(&o).messages.as_slice(),
        [
            _,
            _,
            PromptMessage::ToolResult { .. },
            PromptMessage::ToolResult { .. }
        ]
    ));
    let o = decide(command(begin(Ask)).state, ConfirmDecision::Cancel, None);
    done(&o, StopReason::Cancelled);
}

#[test]
fn steer_drains_before_follow_up_and_hot_updates_preserve_frozen_bytes() {
    let o = start(config(Ask), vec![], vec![]);
    let frozen = prompt(&o).clone();
    let mut s = o.state;
    for input in [
        In::FollowUp("排队一".into()),
        In::Steer("先做一".into()),
        In::FollowUp("排队二".into()),
        In::Steer("先做二".into()),
        In::UpdateNotes(vec!["新备忘".into()]),
        In::SetTrustMode(Workspace),
        In::UpdateRules {
            rules: vec![rule("new", "before_prompt", "add_context")],
            project_hash: None,
            trusted_project: None,
        },
    ] {
        let o = step(s, input);
        assert!(o.effects.is_empty());
        s = o.state;
    }
    let o = step(
        s,
        In::ModelDone(ModelOutcome {
            usage: Some(TokenUsage {
                cached_read: Some(3),
                ..Default::default()
            }),
            ..Default::default()
        }),
    );
    assert_eq!(o.state.config.trust_mode, Workspace);
    assert!(o.state.steer_queue.is_empty());
    assert_eq!(o.state.follow_up_queue.len(), 2);
    assert_eq!(o.state.last_snapshot.as_ref().unwrap().cached_tokens, 3);
    let mut previous = prompt(&o).clone();
    assert_eq!(previous.system_segments, frozen.system_segments);
    assert!(previous.system().eq(frozen.system()));
    assert!(previous.messages.starts_with(&frozen.messages));
    assert_eq!(
        previous.system_deltas,
        [
            "更新规则 new：提示内容",
            "让 AI 记住（移除）：常驻",
            "让 AI 记住（新增）：新备忘"
        ]
    );
    assert!(matches!(
        previous.messages[1],
        PromptMessage::Assistant { .. }
    ));
    assert_eq!(
        previous.messages[2..],
        [
            PromptMessage::User(previous.system_deltas.join("\n")),
            PromptMessage::User("先做一".into()),
            PromptMessage::User("先做二".into())
        ]
    );
    let mut s = o.state;
    for expected in ["排队一", "排队二"] {
        let o = stop(s);
        assert!(prompt(&o).system().eq(frozen.system()));
        assert!(prompt(&o).messages.starts_with(&previous.messages));
        assert_eq!(prompt(&o).messages.len(), previous.messages.len() + 2);
        previous = prompt(&o).clone();
        let last = o.state.lineage.last().unwrap();
        assert_eq!(last.text.as_deref(), Some(expected));
        assert_eq!(last.entry_type, Entry::FollowUp);
        s = o.state;
    }
    done(&stop(s), StopReason::Completed);
}

fn fail(s: LoopState) -> StepOutput {
    completed(command(s).state, &["1"], false)
}

#[test]
fn stuck_hints_are_bounded_success_resets_and_max_turns_ends() {
    let mut s = start(
        config(Workspace),
        vec![],
        vec![rule("stuck", "on_stuck", "continue_with_hint")],
    )
    .state;
    s = fail(s).state;
    assert_eq!(s.consecutive_failures, 1);
    s = completed(command(s).state, &["1"], true).state;
    assert_eq!(s.consecutive_failures, 0);
    for i in 1..=3 {
        let o = fail(fail(fail(s).state).state);
        if i == 3 {
            done(&o, StopReason::Stuck);
            assert_eq!(o.state.stuck_interventions, 2);
        } else {
            assert_eq!(o.state.stuck_interventions, i);
            assert!(o
                .events
                .iter()
                .any(|e| matches!(e,Hook(h) if h.slot==RuleSlot::OnStuck)));
            assert!(prompt(&o)
                .messages
                .ends_with(&[PromptMessage::User("提示内容".into())]));
        }
        s = o.state;
    }
    let mut s = begin(Workspace);
    s.config.max_turns = 1;
    done(&fail(s), StopReason::MaxTurns);
}

#[test]
fn steer_preempts_stuck_and_pause_can_resume() {
    let mut s = start(
        config(Workspace),
        vec![],
        vec![rule("pause", "on_stuck", "pause")],
    )
    .state;
    s.config.stuck_repeat_threshold = 1;
    let o = fail(step(s, In::Steer("先看看".into())).state);
    assert_eq!(o.state.stuck_interventions, 0);
    let o = fail(o.state);
    assert_eq!(beats(&o), [Settling, Paused]);
    assert_eq!(o.state.stuck_interventions, 1);
    let o = approve(o.state, None);
    assert_eq!(o.state.phase, Reasoning);
}

#[test]
fn skipping_stuck_pause_forwards_guidance_to_next_prompt() {
    let mut config = config(Workspace);
    config.stuck_repeat_threshold = 1;
    for reason in [" 先检查依赖，再重试。 ", " \t "] {
        let rule = rule("pause", "on_stuck", "pause");
        let paused = fail(start(config.clone(), vec![], vec![rule]).state);
        assert_eq!(beats(&paused), [Settling, Paused]);
        let decision = ConfirmDecision::Skip {
            reason: reason.into(),
        };
        let resumed = decide(paused.state, decision, None);
        assert_eq!(beats(&resumed), [Settling, Assembling, Reasoning]);
        let messages = &prompt(&resumed).messages;
        if reason.trim().is_empty() {
            assert!(matches!(
                messages.last(),
                Some(PromptMessage::ToolResult { .. })
            ));
        } else {
            assert_eq!(messages.last(), Some(&PromptMessage::User(reason.into())));
        }
    }
}

fn run_done(s: LoopState, id: &str, exit_code: i32) -> StepOutput {
    step(
        s,
        In::RuleRunCompleted {
            rule_id: id.into(),
            exit_code,
            stderr_snippet: format!("编译错误{}尾部", "锈".repeat(3000)),
            duration_ms: 72,
        },
    )
}

fn assert_run(o: &StepOutput, slot: RuleSlot, id: &str) {
    assert_eq!(o.state.phase, Acting);
    assert!(matches!(o.effects.last(),Some(RunRuleCommand{
        rule_id,slot:k,argv,timeout_secs:30,on_nonzero:RuleOnNonZero::FeedStderrToModel,..
    }) if *k==slot && rule_id==id && argv==&["cargo","check","--quiet"]));
}

#[test]
fn after_tool_multiple_hooks_finish_before_next_batch_and_results_remain_adjacent() {
    let rules = vec![
        rule("hint", "after_tool", "add_hint"),
        rule("run", "after_tool", "run"),
    ];
    let s = start(config(Workspace), vec![], rules).state;
    let o = resolve(tools(
        s,
        vec![
            call("a", "read", "a"),
            call("b", "read", "b"),
            call("c", "read", "c"),
            call("d", "write", "d"),
        ],
    ));
    let o = completed(o.state, &["a", "b", "c"], true);
    assert_run(&o, RuleSlot::AfterTool, "run");
    assert!(o
        .events
        .iter()
        .any(|e| matches!(e,Hook(h) if h.kind==HookKind::Hint && h.slot==RuleSlot::AfterTool)));
    let o = run_done(o.state, "run", 0);
    assert_run(&o, RuleSlot::AfterTool, "run");
    let o = run_done(o.state, "run", 1);
    assert_eq!(o.state.rule_trigger_counts["run"], 2);
    check_batch(&o, SerialWrite, &["d"]);
    let o = completed(o.state, &["d"], true);
    assert_eq!(o.state.rule_trigger_counts["run"], 2);
    let msgs = &prompt(&o).messages;
    assert!(msgs[2..6]
        .iter()
        .all(|m| matches!(m, PromptMessage::ToolResult { .. })));
    assert!(msgs[6..].iter().any(
        |m| matches!(m,PromptMessage::User(s) if s.contains("编译错误") && !s.contains("尾部"))
    ));
}

#[test]
fn before_stop_runs_on_matching_changes_and_success_stops() {
    let mut r = rule("cargo", "before_stop", "run");
    r.modified_glob = Some("**/*.rs".into());
    let s = start(config(Workspace), vec![], vec![r]).state;
    let o = resolve(tools(s, vec![call("w", "write", "src/a.rs")]));
    let result = ToolExecutionResult {
        call_id: "w".into(),
        ok: true,
        modified_paths: vec!["src/a.rs".into()],
        ..Default::default()
    };
    let o = step(
        o.state,
        In::ToolBatchCompleted {
            results: vec![result],
        },
    );
    assert_eq!(o.state.modified_paths, ["src/a.rs"]);
    let o = stop(o.state);
    assert_run(&o, RuleSlot::BeforeStop, "cargo");
    let stale = run_done(o.state, "stale", 0);
    assert!(stale.effects.is_empty());
    let o = run_done(stale.state, "cargo", 0);
    assert!(o.events.iter().any(|e|matches!(e,Hook(h) if h.kind==HookKind::Run && h.duration_ms==Some(72) && h.exit_code==Some(0))));
    done(&o, StopReason::Completed);
}

#[test]
fn before_stop_feedback_is_bounded_and_precedes_followup() {
    let s = start(
        config(Workspace),
        vec![],
        vec![rule("cargo", "before_stop", "run")],
    )
    .state;
    let mut s = step(s, In::FollowUp("下一题".into())).state;
    for i in 1..=2 {
        let o = stop(s);
        assert_run(&o, RuleSlot::BeforeStop, "cargo");
        let o = run_done(o.state, "cargo", 101);
        assert_eq!(o.state.rule_trigger_counts["cargo"], i);
        assert_eq!(o.state.follow_up_queue.len(), 1);
        assert!(
            matches!(prompt(&o).messages.last(),Some(PromptMessage::User(t)) if t.contains("编译错误") && t.contains("101") && !t.contains("尾部"))
        );
        s = o.state;
    }
    let o = stop(s);
    assert_eq!(o.state.lineage.last().unwrap().entry_type, Entry::FollowUp);
    done(&stop(o.state), StopReason::Completed);
}

#[test]
fn rule_pause_ignore_and_hint_have_distinct_paths() {
    for mode in [RuleOnNonZero::Ignore, RuleOnNonZero::Pause] {
        let mut r = rule("test", "before_stop", "run");
        r.on_nonzero = Some(mode);
        let o = stop(start(config(Ask), vec![], vec![r]).state);
        let o = run_done(o.state, "test", 1);
        if mode == RuleOnNonZero::Pause {
            assert_eq!(o.state.phase, Paused);
            assert!(o
                .state
                .pending_confirm
                .as_ref()
                .unwrap()
                .reason
                .contains("编译错误"));
            done(&approve(o.state, None), StopReason::Completed);
        } else {
            done(&o, StopReason::Completed);
        }
    }
    let mut r = rule("once", "before_stop", "continue_with_hint");
    r.max_triggers_per_run = Some(1);
    let o = stop(start(config(Ask), vec![], vec![r]).state);
    assert_eq!(o.state.phase, Reasoning);
    assert!(
        matches!(prompt(&o).messages.last(),Some(PromptMessage::User(text)) if text=="提示内容")
    );
    done(&stop(o.state), StopReason::Completed);
    let o = stop(
        start(
            config(Ask),
            vec![],
            vec![rule("wait", "before_stop", "pause")],
        )
        .state,
    );
    assert_eq!(beats(&o), [Settling, Paused]);
    done(&approve(o.state, None), StopReason::Completed);
}

#[test]
fn project_requires_both_workspace_and_command_hash_even_in_trust() {
    for (workspace, confirmed, command_hash, allowed) in [
        ("old", true, "cmd", false),
        ("current", false, "cmd", false),
        ("current", true, "other", false),
        ("current", true, "cmd", true),
    ] {
        let mut r = rule("build", "before_stop", "run");
        r.scope = Project;
        r.sha256 = Some("cmd".into());
        r.hash_confirmed = Some(confirmed);
        let o = step(
            begin(Trust),
            In::UpdateRules {
                rules: vec![r],
                project_hash: Some("current".into()),
                trusted_project: Some(TrustedProjectState {
                    workspace_sha256: Some(workspace.into()),
                    confirmed_run_rule_hashes: [command_hash.to_owned()].into(),
                }),
            },
        );
        let o = stop(o.state);
        if allowed {
            assert_run(&o, RuleSlot::BeforeStop, "build");
        } else {
            done(&o, StopReason::Completed);
            assert_eq!(o.effects.len(), 1);
        }
    }
}

fn delegate() -> StepOutput {
    delegate_from(LoopState::new(config(Workspace)))
}

fn delegate_from(s: LoopState) -> StepOutput {
    step(
        s,
        In::DelegatePeer {
            track_id: "p".into(),
            peer_id: "codex".into(),
            peer_name: "Codex".into(),
            task: "测试".into(),
            handoff_summary: "先验证".into(),
            handoff_dir: "src".into(),
        },
    )
}

fn peer_status(o: &StepOutput) -> PeerTrackStatus {
    o.events
        .iter()
        .find_map(|e| match e {
            PeerTrack(p) => Some(p.status),
            _ => None,
        })
        .unwrap()
}

fn peer_pause(s: LoopState) -> StepOutput {
    let req = command(begin(Ask)).state.pending_confirm.unwrap();
    step(
        s,
        In::PeerEvent(PeerEvent::ConfirmRequested {
            track_id: "p".into(),
            req,
            target_paths: vec![],
        }),
    )
}

#[test]
fn delegate_peer_from_done_resets_previous_turn_queues_and_counters() {
    let mut s = step(
        compacting().state,
        In::CompactionDone {
            summary: "前情".into(),
        },
    )
    .state;
    let guard = rule("guard", "before_tool", "ask");
    s.rules.push(guard.clone());
    s.project_hash = Some("project".into());
    s.trusted_project = Some(TrustedProjectState {
        workspace_sha256: s.project_hash.clone(),
        confirmed_run_rule_hashes: ["build".into()].into(),
    });
    s.rule_trigger_counts.insert("build".into(), 2);
    s.stuck_interventions = 2;
    s.consecutive_failures = 1;
    s.last_failure_sig = Some("error".into());
    s.modified_paths.push("old.rs".into());
    s.overflow_compacted_this_turn = true;
    s.length_retries = 2;
    let s = step(s, In::Steer("旧指令".into())).state;
    let s = step(s, In::FollowUp("旧追问".into())).state;
    let s = step(s, In::Cancel).state;
    assert_eq!(s.phase, Done);
    let history = s.lineage.clone();
    let prefix = s.sticky_prefix.clone();
    let snapshot = s.last_snapshot.clone();
    let index = s.step_index;

    let o = delegate_from(s);
    assert!(matches!(o.effects.as_slice(), [RunPeer { .. }]));
    let s = o.state;
    assert!(s.steer_queue.is_empty() && s.follow_up_queue.is_empty());
    assert!(s.rule_trigger_counts.is_empty() && s.modified_paths.is_empty());
    assert_eq!((s.stuck_interventions, s.consecutive_failures), (0, 0));
    assert!(s.last_failure_sig.is_none());
    assert!(!s.overflow_compacted_this_turn);
    assert_eq!(s.length_retries, 0);
    assert_eq!(s.step_index, index + 1);
    assert_eq!(s.sticky_prefix, prefix);
    assert_eq!(s.last_snapshot, snapshot);
    assert_eq!(s.compacted_up_to_id.as_deref(), Some("e_00000003"));
    assert_eq!(s.compaction_summary.as_deref(), Some("前情"));
    assert_eq!(&s.lineage[..history.len()], history);
    assert_eq!(s.lineage.last().unwrap().text.as_deref(), Some("测试"));
    assert_eq!(s.notes, ["常驻"]);
    assert_eq!(s.rules, [guard]);
    assert_eq!(s.project_hash.as_deref(), Some("project"));
    let trusted = s.trusted_project.as_ref().unwrap();
    assert_eq!(trusted.workspace_sha256, s.project_hash);
    assert!(trusted.confirmed_run_rule_hashes.contains("build"));

    let o = step(
        s,
        In::PeerEvent(PeerEvent::Completed {
            track_id: "p".into(),
            summary: "完成".into(),
            usage: PeerUsage::Unknown,
        }),
    );
    done(&o, StopReason::Completed);
}

#[test]
fn peer_progress_confirmation_steer_usage_and_completion() {
    let o = delegate();
    assert_eq!(peer_status(&o), PeerTrackStatus::Running);
    assert_eq!(o.state.phase, Acting);
    assert!(
        matches!(&o.effects[..],[RunPeer{task,peer_id,..}] if task=="测试" && peer_id=="codex")
    );
    let o = step(
        o.state,
        In::PeerEvent(PeerEvent::Started {
            track_id: "p".into(),
            peer_id: "codex".into(),
            handoff_summary: "已交接".into(),
            handoff_dir: "src".into(),
        }),
    );
    let o = step(
        o.state,
        In::PeerEvent(PeerEvent::Progress {
            track_id: "p".into(),
            message: "处理中".into(),
            files_touched: 1,
            files_planned: 2,
        }),
    );
    let o = step(
        o.state,
        In::PeerEvent(PeerEvent::OutputChunk {
            track_id: "p".into(),
            text: "输出".into(),
        }),
    );
    let p = o.state.active_peer.as_ref().unwrap();
    assert_eq!(p.logs, ["输出"]);
    assert_eq!(p.files_touched, 1);
    assert_eq!(p.usage, PeerUsage::Unknown);
    let o = step(o.state, In::Steer("暂停修改".into()));
    assert!(
        matches!(&o.effects[..],[SteerPeer{track_id,text}] if track_id=="p" && text=="暂停修改")
    );
    let o = peer_pause(o.state);
    assert_eq!(o.state.phase, Paused);
    assert_eq!(peer_status(&o), PeerTrackStatus::NeedsConfirm);
    assert!(matches!(&o.effects[..], [RequestConfirm(_)]));
    let o = approve(o.state, None);
    assert!(
        matches!(&o.effects[..],[ResolvePeerConfirm {track_id,decision:ConfirmDecision::Approve{..},..}] if track_id=="p")
    );
    assert_eq!(o.state.phase, Acting);
    let usage = PeerUsage::ExternalSubscription {
        label: "外部订阅".into(),
    };
    let o = step(
        o.state,
        In::PeerEvent(PeerEvent::Completed {
            track_id: "p".into(),
            summary: "已验证".into(),
            usage: usage.clone(),
        }),
    );
    assert_eq!(beats(&o), [Settling, Done]);
    assert!(o
        .events
        .iter()
        .any(|e| matches!(e,PeerTrack(p) if p.status==PeerTrackStatus::Done && p.usage==usage)));
    done(&o, StopReason::Completed);
}

#[test]
fn peer_failures_and_cancellation_do_not_retry_or_accept_other_tracks() {
    let o = step(
        delegate().state,
        In::PeerEvent(PeerEvent::Cancelled {
            track_id: "other".into(),
            uncertain: false,
        }),
    );
    assert!(o.effects.is_empty() && o.events.is_empty());
    assert_eq!(o.state.phase, Acting);
    for event in [
        PeerEvent::Cancelled {
            track_id: "p".into(),
            uncertain: true,
        },
        PeerEvent::Failed {
            track_id: "p".into(),
            error: "断开".into(),
            uncertain: true,
        },
    ] {
        let o = step(delegate().state, In::PeerEvent(event));
        assert_eq!(peer_status(&o), PeerTrackStatus::Uncertain);
        assert!(matches!(o.effects.as_slice(), [CompleteTurn { .. }]));
        assert!(o.state.active_peer.is_none());
    }
    let o = step(
        delegate().state,
        In::PeerEvent(PeerEvent::Cancelled {
            track_id: "p".into(),
            uncertain: false,
        }),
    );
    assert_eq!(peer_status(&o), PeerTrackStatus::Cancelled);
    done(&o, StopReason::Cancelled);
    for o in [delegate(), peer_pause(delegate().state)] {
        let o = step(o.state, In::Cancel);
        assert!(matches!(&o.effects[..],[CancelPeer{track_id},CompleteTurn{..}] if track_id=="p"));
        done(&o, StopReason::Cancelled);
    }
}

#[test]
fn cancel_is_terminal_in_every_active_phase_including_transient_beats() {
    let mut assembling = begin(Ask);
    assembling.phase = Assembling;
    let mut settling = begin(Workspace);
    settling.phase = Settling;
    let running = stop(
        start(
            config(Workspace),
            vec![],
            vec![rule("build", "before_stop", "run")],
        )
        .state,
    );
    for s in [
        assembling,
        compacting().state,
        begin(Ask),
        tools(begin(Ask), vec![call("r", "read", "a")]).state,
        command(begin(Ask)).state,
        command(begin(Trust)).state,
        running.state,
        settling,
    ] {
        let o = step(s, In::Cancel);
        assert_eq!(beats(&o), [Done]);
        done(&o, StopReason::Cancelled);
        assert_eq!(o.effects.len(), 1);
        let o = step(o.state, In::Cancel);
        assert!(o.effects.is_empty() && o.events.is_empty());
    }
}

#[test]
fn subsequent_turn_reuses_summary_only_on_its_own_branch() {
    let input = |lineage| In::StartTurn {
        text: "再检查".into(),
        lineage,
        notes: vec![],
        rules: vec![],
        project_hash: None,
        trusted_project: None,
    };
    let o = step(
        compacting().state,
        In::CompactionDone {
            summary: "旧分支摘要".into(),
        },
    );
    let mut s = stop(o.state).state;
    s.config.context_limit_tokens = 128_000;
    let history = s.lineage.clone();
    let o = step(s, input(history));
    assert!(prompt(&o)
        .system_segments
        .iter()
        .any(|seg| seg.text.contains("旧分支摘要")));
    assert!(prompt(&o)
        .messages
        .ends_with(&[PromptMessage::User("再检查".into())]));
    let o = step(stop(o.state).state, input(previous()[..2].to_vec()));
    assert!(o.state.compaction_summary.is_none());
    assert!(prompt(&o)
        .system_segments
        .iter()
        .all(|seg| !seg.text.contains("旧分支摘要")));
}

#[test]
fn approval_cannot_reuse_a_stale_path_or_override_new_skip_policy() {
    let s = write(Ask, "a").state;
    let o = decide(
        s,
        ConfirmDecision::Approve {
            upgrade_trust_mode: Some(Workspace),
        },
        Some(PathFacts {
            is_config_path: true,
            ..facts("a")
        }),
    );
    assert_eq!(o.state.config.trust_mode, Ask);
    assert!(matches!(&o.effects[..],[RequestConfirm(req)] if req.is_config_write==Some(true)));
    let s = command(begin(Ask)).state;
    let o = step(
        s,
        In::UpdateRules {
            rules: vec![rule("deny", "before_tool", "skip")],
            project_hash: None,
            trusted_project: None,
        },
    );
    let o = approve(o.state, None);
    assert!(matches!(&o.effects[..],[RecordToolResult(r),StreamModel{..}] if r.skipped));
}

#[test]
fn peer_followup_only_runs_after_definite_success() {
    let s = step(delegate().state, In::FollowUp("查看变更".into())).state;
    let o = step(
        s,
        In::PeerEvent(PeerEvent::Completed {
            track_id: "p".into(),
            summary: "完成".into(),
            usage: PeerUsage::Unknown,
        }),
    );
    assert!(
        matches!(prompt(&o).messages.as_slice(),[PromptMessage::User(_),PromptMessage::Assistant{text,..},PromptMessage::User(next)] if text=="完成" && next=="查看变更")
    );
    let s = step(delegate().state, In::FollowUp("暂勿继续".into())).state;
    let o = step(
        s,
        In::PeerEvent(PeerEvent::Failed {
            track_id: "p".into(),
            error: "中断".into(),
            uncertain: true,
        }),
    );
    done(&o, StopReason::Error("中断".into()));
    assert_eq!(o.effects.len(), 1);
}

#[test]
fn malformed_proposals_and_stale_completions_cannot_run_the_wrong_batch() {
    let o = tools(
        begin(Trust),
        vec![call("x", "exec", "foo"), call("x", "exec", "bar")],
    );
    assert!(matches!(
        o.effects.as_slice(),
        [CompleteTurn {
            reason: StopReason::Error(_)
        }]
    ));
    assert!(o.state.lineage.iter().all(|e| e.tool_calls.is_none()));
    let o = command(begin(Trust));
    let o = completed(o.state, &["stale"], true);
    assert_eq!(o.state.phase, Acting);
    assert!(o.effects.is_empty());
    let o = completed(o.state, &["1"], true);
    assert_eq!(o.state.phase, Reasoning);
}

#[test]
fn pending_writes_are_checked_again_on_trust_downgrade() {
    let o = resolve(tools(
        begin(Workspace),
        vec![call("r", "read", "a"), call("w", "write", "b")],
    ));
    check_batch(&o, ParallelReadOnly, &["r"]);
    let o = step(o.state, In::SetTrustMode(Ask));
    let o = completed(o.state, &["r"], true);
    assert_eq!(beats(&o), [Checking, Paused]);
    assert!(
        matches!(o.effects.last(),Some(RequestConfirm(req)) if req.trust_mode==Ask && req.command_or_path=="b")
    );
    let o = approve(o.state, None);
    check_batch(&o, SerialWrite, &["w"]);
    let o = completed(o.state, &["w"], true);
    assert_eq!(o.state.modified_paths, ["b"]);
}
