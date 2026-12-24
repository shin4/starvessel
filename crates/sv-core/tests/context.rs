use serde_json::{json, to_vec};
use sv_core::{context::*, rules::*, tree::parse_jsonl};
use sv_types::{ContextBucketKey::*, *};

fn history() -> Vec<SessionEntry> {
    let report = parse_jsonl(
        r#"{"v":1,"id":"e_00000000","parent":null,"ts":1,"type":"session_meta","title":"历史"}
{"id":"e_00000001","parent":"e_00000000","ts":2,"type":"notes","items":["旧备忘"]}
{"id":"e_00000002","parent":"e_00000001","ts":3,"type":"user","text":"读文件"}
{"id":"e_00000003","parent":"e_00000002","ts":4,"type":"assistant","text":"看看","thought":{"summary":"分析","opaque":{"wire":"openai_chat:deepseek","kind":"reasoning_content","payload":"abcd"}},"tool_calls":[{"id":"r","name":"read","args":{"path":"src/lib.rs"}},{"id":"f","name":"find","args":{"path":"."}}]}
{"id":"e_00000004","parent":"e_00000003","ts":5,"type":"tool_result","call_id":"r","ok":true,"output":"fn main() {}","summary":"摘要"}
{"id":"e_00000005","parent":"e_00000004","ts":6,"type":"tool_result","call_id":"f","ok":true,"summary":"两个文件"}
{"id":"e_00000006","parent":"e_00000005","ts":7,"type":"steer","text":"改用中文"}
{"id":"e_00000007","parent":"e_00000006","ts":8,"type":"follow_up","text":"继续"}
{"id":"e_00000008","parent":"e_00000002","ts":9,"type":"user","text":"其他分支"}
"#,
    );
    assert!(report.skipped_lines.is_empty());
    report.tree.project_lineage("e_00000007").unwrap().entries
}

fn rule(id: &str, value: &str) -> Rule {
    parse_rule_toml(
        &format!(
            r#"id="{id}"
name="提醒"
slot="before_prompt"
enabled=true
[action]
kind="add_context"
content="{value}""#
        ),
        RuleScope::Global,
        None,
    )
    .unwrap()
}

fn view(base: &str, rules: &[Rule], notes: &[&str], previous: Option<&ContextView>) -> ContextView {
    build(
        rules,
        notes,
        previous,
        ContextBuildInput {
            base_system: base,
            ..Default::default()
        },
    )
}

fn build(
    rules: &[Rule],
    notes: &[&str],
    previous: Option<&ContextView>,
    input: ContextBuildInput,
) -> ContextView {
    let ctx = ToolEvalContext {
        rules,
        ..Default::default()
    };
    assemble_context(&ContextBuildInput {
        before_prompt_rules: &evaluate_before_prompt(&ctx),
        pinned_notes: &notes.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        sticky_prefix: previous.map(|v| &v.sticky_prefix),
        previous_snapshot: previous.map(|v| &v.snapshot),
        ..input
    })
}

// One JSON record per segment list / message, so a longer conversation only appends bytes.
fn prompt_bytes(wire: &WirePrompt) -> Vec<u8> {
    use PromptMessage::*;
    let mut bytes = to_vec(&wire.system().collect::<Vec<_>>()).unwrap();
    for message in &wire.messages {
        let record = match message {
            User(text) => json!(["user", text]),
            Assistant {
                text,
                thought,
                tool_calls,
            } => json!(["assistant", text, thought, tool_calls]),
            ToolResult {
                id: call_id,
                name: tool_name,
                output,
            } => json!(["tool", call_id, tool_name, output]),
        };
        bytes.push(b'\n');
        serde_json::to_writer(&mut bytes, &record).unwrap();
    }
    bytes
}

fn assert_prefix(earlier: &ContextView, later: &ContextView) {
    let (a, b) = (&earlier.wire_prompt, &later.wire_prompt);
    assert_eq!(a.system_segments, b.system_segments);
    assert!(a.system().eq(b.system()));
    assert!(prompt_bytes(b).starts_with(&prompt_bytes(a)));
    assert!(b.messages.starts_with(&a.messages));
    assert!(b.system_deltas.starts_with(&a.system_deltas));
}

fn turns() -> Vec<SessionEntry> {
    (0..7)
        .map(|i| {
            let role = if i % 2 == 0 { "user" } else { "assistant" };
            serde_json::from_value(json!({
                "id": format!("e_{i:08x}"), "parent": null, "ts": i, "type": role,
                "text": format!("{role} \"{i}\"\n中文")
            }))
            .unwrap()
        })
        .collect()
}

#[test]
fn prefix_never_changes_deltas_are_idempotent_even_after_reverting() {
    let a = view("系统\nA", &[rule("x", "甲")], &["原文"], None);
    assert!(a.wire_prompt.system_deltas.is_empty());
    assert_eq!(a.wire_prompt.system_segments.len(), 2);
    assert!(a.wire_prompt.system_segments.iter().all(|s| s.cacheable));
    let next = [rule("x", "乙"), rule("y", "丙")];
    let b = view("系统 B", &next, &["新增"], Some(&a));
    assert_eq!(b.snapshot.buckets[1].detail_count, Some(3));
    let delta = b.wire_prompt.system_deltas.join("\n");
    for value in ["乙", "丙", "新增", "原文", "系统 B"] {
        assert!(delta.contains(value));
    }
    assert!(b
        .snapshot
        .turn_deltas
        .iter()
        .any(|d| d.label.contains("规则")));
    let c = view("系统 B", &next, &["新增"], Some(&b));
    assert_eq!(b.sticky_prefix, c.sticky_prefix);
    assert!(c.snapshot.turn_deltas.is_empty());
    let d = view("系统\nA", &[rule("x", "甲")], &["原文"], Some(&c));
    assert!(d
        .wire_prompt
        .system_deltas
        .starts_with(&b.wire_prompt.system_deltas));
    assert!(d.wire_prompt.system_deltas.len() > b.wire_prompt.system_deltas.len());
    assert_eq!(d.snapshot.buckets[1].detail_count, Some(2));
    for v in [&b, &c, &d] {
        assert_prefix(&a, v);
        assert_eq!(v.snapshot.buckets[3].tokens, 0);
        assert_eq!(
            v.snapshot.total_tokens,
            a.snapshot.total_tokens
                + v.wire_prompt
                    .system_deltas
                    .iter()
                    .map(|s| estimate_tokens(s))
                    .sum::<u64>()
        );
    }
    assert_eq!(b.wire_prompt.messages, [PromptMessage::User(delta)]);
    assert_eq!(b.wire_prompt, c.wire_prompt);
    assert_prefix(&c, &d);
    assert_eq!(d.wire_prompt.messages.len(), 2);
    assert_eq!(
        b.snapshot.buckets[0].tokens,
        a.snapshot.buckets[0].tokens + estimate_tokens("更新系统设定：系统 B")
    );
}

#[test]
fn four_turns_preserve_every_sent_byte_including_the_reply_and_delta() {
    let mut h = turns();
    let run = |entries: &[SessionEntry], rule_text, note, prev: Option<&ContextView>| {
        build(
            &[rule("x", rule_text)],
            &[note],
            prev,
            ContextBuildInput {
                base_system: "系统",
                lineage: entries,
                ..Default::default()
            },
        )
    };
    let a = run(&h[..1], "甲", "旧", None);
    let b = run(&h[..3], "甲", "旧", Some(&a));
    assert_prefix(&a, &b);
    assert!(b.wire_prompt.system_deltas.is_empty());
    let mut with_reply = b.wire_prompt.clone();
    with_reply.messages.push(PromptMessage::Assistant {
        text: h[3].text.clone().unwrap(),
        thought: None,
        tool_calls: vec![],
    });
    let c = run(&h[..5], "乙", "新", Some(&b));
    assert_prefix(&b, &c);
    assert!(prompt_bytes(&c.wire_prompt).starts_with(&prompt_bytes(&with_reply)));
    assert_eq!(
        c.wire_prompt.system_deltas,
        [
            "更新规则 x：乙",
            "让 AI 记住（移除）：旧",
            "让 AI 记住（新增）：新"
        ]
    );
    assert_eq!(
        c.wire_prompt.messages[4..],
        [
            PromptMessage::User(c.wire_prompt.system_deltas.join("\n")),
            PromptMessage::User(h[4].text.clone().unwrap()),
        ]
    );
    let baseline = run(&h[..5], "甲", "旧", Some(&b));
    assert_eq!(
        c.entry_context.buckets[2..],
        baseline.entry_context.buckets[2..]
    );
    assert_eq!(
        c.entry_context.buckets[1],
        baseline.entry_context.buckets[1]
            + c.wire_prompt
                .system_deltas
                .iter()
                .map(|s| estimate_tokens(s))
                .sum::<u64>()
    );
    for (i, entry) in h.iter_mut().enumerate() {
        entry.id = format!("e_{:08x}", i + 100);
    }
    let d = run(&h, "乙", "新", Some(&c));
    assert_prefix(&c, &d);
    assert_eq!(d.wire_prompt.messages.len(), 8);
    assert_eq!(c.wire_prompt.system_deltas, d.wire_prompt.system_deltas);
}

#[test]
fn consecutive_steers_only_move_the_new_delta_before_unsent_messages() {
    let h = history();
    let run = |end, notes: &[&str], prev: Option<&ContextView>| {
        build(
            &[],
            notes,
            prev,
            ContextBuildInput {
                lineage: &h[..end],
                ..Default::default()
            },
        )
    };
    let a = run(7, &[], None);
    let b = run(8, &["新增"], Some(&a));
    assert_prefix(&a, &b);
    assert_eq!(
        b.wire_prompt.messages[5..],
        [
            PromptMessage::User("让 AI 记住（新增）：新增".into()),
            PromptMessage::User("继续".into()),
        ]
    );
    let c = run(8, &[], Some(&b));
    assert_prefix(&b, &c);
    assert_eq!(
        c.wire_prompt.messages.last(),
        Some(&PromptMessage::User("让 AI 记住（移除）：新增".into()))
    );
}

#[test]
fn hot_updates_follow_all_paired_results_even_if_results_arrive_later() {
    use PromptMessage::*;
    let h = history();
    let run = |end, notes: &[&str], prev: Option<&ContextView>| {
        build(
            &[],
            notes,
            prev,
            ContextBuildInput {
                lineage: &h[..end],
                ..Default::default()
            },
        )
    };
    let a = run(3, &[], None);
    for end in [4, 5, 6] {
        let pending = run(end, &["热更新"], Some(&a));
        let paired = run(6, &["热更新"], Some(&pending));
        assert_prefix(&a, &paired);
        assert!(matches!(&paired.wire_prompt.messages[..], [
            User(_), Assistant { tool_calls, .. }, ToolResult { id: first, .. },
            ToolResult { id: second, .. }, User(delta)
        ] if tool_calls.len() == 2 && first == "r" && second == "f" && delta == "让 AI 记住（新增）：热更新"));
        let next = run(8, &["热更新"], Some(&paired));
        assert_prefix(&paired, &next);
        assert_eq!(next.wire_prompt.messages.len(), 7);
    }
}

#[test]
fn compaction_freezes_current_state_then_accepts_new_edits_in_the_tail() {
    let h = turns();
    let a = build(
        &[rule("old", "旧规则")],
        &["最初"],
        None,
        ContextBuildInput {
            base_system: "初始系统",
            lineage: &h[..1],
            ..Default::default()
        },
    );
    let active = [rule("tip", "保留规则")];
    let b = build(
        &active,
        &["保留甲", "保留乙"],
        Some(&a),
        ContextBuildInput {
            base_system: "新系统",
            lineage: &h[..3],
            ..Default::default()
        },
    );
    assert_prefix(&a, &b);
    let input = |end| ContextBuildInput {
        base_system: "新系统",
        compaction_summary: Some("进度一"),
        compacted_up_to_id: Some(&h[1].id),
        lineage: &h[..end],
        ..Default::default()
    };
    let compact = build(&active, &["保留甲", "保留乙"], Some(&b), input(3));
    assert_eq!(
        compact.entry_context.compacted_up_to_id.as_ref(),
        Some(&h[1].id)
    );
    assert_eq!(
        compact.entry_context.system_preview.as_deref(),
        Some("新系统")
    );
    assert_eq!(
        compact.entry_context.rules_preview.as_ref().unwrap(),
        &["保留规则", "保留甲", "保留乙"]
    );
    assert!(compact.wire_prompt.system_deltas.is_empty());
    assert_eq!(
        compact.wire_prompt.messages,
        [PromptMessage::User(h[2].text.clone().unwrap())]
    );
    let system = &compact.wire_prompt.system_segments;
    assert_eq!(system[..2], a.wire_prompt.system_segments);
    assert_eq!(system.len(), 3);
    let recap = &system[2];
    assert!(!recap.cacheable);
    assert!(recap.text.starts_with("此前摘要：进度一"));
    for text in ["新系统", "保留规则", "保留甲", "保留乙"] {
        assert!(recap.text.contains(text), "{recap:?}");
    }
    assert!(!recap.text.contains("最初") && !recap.text.contains("旧规则"));
    let edit = build(&active, &["保留乙", "新条目"], Some(&compact), input(5));
    assert_prefix(&compact, &edit);
    assert_eq!(
        edit.wire_prompt.system_deltas,
        ["让 AI 记住（移除）：保留甲", "让 AI 记住（新增）：新条目"]
    );
    assert_eq!(
        edit.wire_prompt.messages[2..],
        [
            PromptMessage::User(edit.wire_prompt.system_deltas.join("\n")),
            PromptMessage::User(h[4].text.clone().unwrap()),
        ]
    );
    let next = build(&active, &["保留乙", "新条目"], Some(&edit), input(7));
    assert_prefix(&edit, &next);
    let again = build(
        &active,
        &["保留乙", "新条目"],
        Some(&next),
        ContextBuildInput {
            compaction_summary: Some("进度二"),
            compacted_up_to_id: Some(&h[5].id),
            ..input(7)
        },
    );
    assert!(again.wire_prompt.system_deltas.is_empty());
    let text = &again.wire_prompt.system_segments[2].text;
    assert!(text.contains("保留乙") && text.contains("新条目") && !text.contains("保留甲"));
}

#[test]
fn compaction_shifts_retained_batches_by_projected_messages_only() {
    let mut h = turns();
    h.splice(0..0, history().drain(..2));
    // The two synthetic sources both number their entries from zero.
    for (i, e) in h.iter_mut().enumerate() {
        e.id = format!("e_{i:08x}");
    }
    let input = |end| ContextBuildInput {
        lineage: &h[..end],
        ..Default::default()
    };
    let a = build(&[], &[], None, input(3));
    let b = build(&[], &["甲"], Some(&a), input(5));
    let c = build(&[], &["甲", "乙"], Some(&b), input(7));
    let compact = |end| ContextBuildInput {
        compacted_up_to_id: Some(&h[3].id),
        compaction_summary: Some("已完成"),
        ..input(end)
    };
    let d = build(&[], &["甲", "乙"], Some(&c), compact(7));
    assert_eq!(d.wire_prompt.system_deltas, ["让 AI 记住（新增）：乙"]);
    assert_eq!(d.wire_prompt.messages, c.wire_prompt.messages[3..]);
    let e = build(&[], &["甲", "乙"], Some(&d), compact(9));
    assert_prefix(&d, &e);
    assert_eq!(e.wire_prompt.messages.len(), 6);
}

#[test]
fn emptied_initial_state_is_explicit_in_the_empty_tail_summary() {
    let a = view("系统", &[rule("x", "不再生效")], &["旧条目"], None);
    let b = view("系统", &[], &[], Some(&a));
    let h = turns();
    let c = build(
        &[],
        &[],
        Some(&b),
        ContextBuildInput {
            base_system: "系统",
            lineage: &h[..1],
            compacted_up_to_id: Some(&h[0].id),
            compaction_summary: Some("已结束"),
            ..Default::default()
        },
    );
    assert!(c.wire_prompt.system_deltas.is_empty());
    assert_eq!(c.wire_prompt.system_segments, a.wire_prompt.system_segments);
    let [PromptMessage::User(recap)] = &c.wire_prompt.messages[..] else {
        panic!()
    };
    assert!(recap.starts_with("此前摘要：已结束"));
    assert!(recap.contains("规则") && recap.contains("让 AI 记住") && recap.contains("清空"));
    assert!(!recap.contains("不再生效") && !recap.contains("旧条目"));
}

#[test]
fn estimate_empty_cjk_ascii_and_cache_boundaries() {
    for (text, expected) in [
        ("", 0),
        (" ", 1),
        ("中文かな한𠀀", 6),
        ("Rust", 1),
        ("fn f()", 2),
        ("代码abcd!", 4),
    ] {
        assert_eq!(estimate_tokens(text), expected);
    }
    let v = assemble_context(&ContextBuildInput::default());
    assert_eq!(v.snapshot.total_tokens, 0);
    assert_eq!(v.snapshot.cache_hit_ratio, 0.0);
    assert_eq!(v.snapshot.limit_tokens, 128_000);
    for (cached_read, expected) in [(None, 0), (Some(1), 1), (Some(u64::MAX), 2)] {
        let v = assemble_context(&ContextBuildInput {
            base_system: "中文",
            last_usage: Some(&TokenUsage {
                cached_read,
                cached_write: Some(99),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(v.snapshot.cached_tokens, expected);
        assert_eq!(v.entry_context.cached_tokens, expected);
        assert_eq!(v.snapshot.cache_hit_ratio, expected as f64 / 2.0);
    }
}

#[test]
fn projected_wire_preserves_thought_pairs_and_bucket_deltas() {
    let h = history();
    let input = ContextBuildInput {
        lineage: &h[..3],
        base_system: "系统",
        pinned_notes: &["常驻".into()],
        ..Default::default()
    };
    let first = assemble_context(&input);
    let v = assemble_context(&ContextBuildInput {
        lineage: &h,
        previous_snapshot: Some(&first.snapshot),
        ..input
    });
    let buckets = &v.snapshot.buckets;
    assert_eq!(
        buckets
            .iter()
            .map(|b| (b.key, b.label.as_str()))
            .collect::<Vec<_>>(),
        [
            (System, "系统设定"),
            (RulesAndNotes, "我的常驻与规则"),
            (FilesAndTools, "读过的文件与工具"),
            (Conversation, "对话与执行记录")
        ]
    );
    assert_eq!(buckets[1].detail_count, Some(1));
    assert_eq!(v.entry_context.buckets[..2], [2, 2]);
    assert!(buckets[2].tokens >= estimate_tokens("fn main() {}") + 4);
    assert_eq!(buckets[3].tokens, 3 + 2 + 2 + 1 + 4 + 2);
    assert_eq!(
        v.entry_context.buckets,
        std::array::from_fn(|i| buckets[i].tokens)
    );
    assert_eq!(
        v.snapshot.total_tokens,
        v.entry_context.buckets.iter().sum::<u64>()
    );
    let deltas = &v.snapshot.turn_deltas;
    assert_eq!(
        deltas.iter().map(|d| d.tokens_delta).sum::<i64>(),
        (v.snapshot.total_tokens - first.snapshot.total_tokens) as i64
    );
    assert!(deltas.iter().any(|d| d.label.contains("src/lib.rs")));
    assert!(deltas
        .iter()
        .any(|d| d.label.contains("插话") && d.label.contains("改用中文")));
    use PromptMessage::*;
    assert!(matches!(&v.wire_prompt.messages[..], [
        User(q),Assistant{thought,tool_calls,..},
        ToolResult{id:call_id,name:tool_name,output},ToolResult{output: summary,..},User(steer),User(next)
    ] if q=="读文件" && *thought == h[3].thought && tool_calls.len()==2 &&
        call_id=="r" && tool_name=="read" && output=="[成功]\nfn main() {}" && summary=="[成功]\n两个文件" &&
        steer=="改用中文" && next=="继续"));
}

#[test]
fn safe_cut_keeps_pairs_and_summary_is_not_a_causal_entry() {
    let h = history();
    let original = h.clone();
    assert!(select_compaction_slice(&h[..6], 1).is_none());
    let plan = select_compaction_slice(&h, 2).unwrap();
    assert_eq!(plan.compacted_up_to_id, h[5].id);
    let messages = plan.compaction_prompt.messages;
    assert_eq!(messages.len(), 5);
    assert!(matches!(&messages[3],PromptMessage::ToolResult{id: call_id, ..} if call_id=="f"));
    assert!(matches!(&messages[4], PromptMessage::User(q) if q.contains("精简")));
    let before = assemble_context(&ContextBuildInput {
        lineage: &h,
        ..Default::default()
    });
    let v = assemble_context(&ContextBuildInput {
        lineage: &h,
        previous_snapshot: Some(&before.snapshot),
        compaction_summary: Some("查过了"),
        compacted_up_to_id: Some(&h[5].id),
        ..Default::default()
    });
    assert_eq!(v.wire_prompt.messages.len(), 2);
    assert!(v
        .wire_prompt
        .system_segments
        .iter()
        .any(|s| !s.cacheable && s.text.contains("查过了")));
    assert!(v.snapshot.total_tokens < before.snapshot.total_tokens);
    assert!(v
        .snapshot
        .turn_deltas
        .iter()
        .any(|d| d.tokens_delta < 0 && d.label.contains("精简")));
    for invalid in ["other", &h[4].id] {
        let stale = assemble_context(&ContextBuildInput {
            lineage: &h,
            compaction_summary: Some("无效"),
            compacted_up_to_id: Some(invalid),
            ..Default::default()
        });
        assert_eq!(before.wire_prompt, stale.wire_prompt);
    }
    assert_eq!(original, h);
}

#[test]
fn threshold_is_inclusive_only_with_older_turns() {
    let h = history();
    let input = ContextBuildInput {
        lineage: &h,
        compact_threshold_ratio: 0.5,
        ..Default::default()
    };
    let n = assemble_context(&input).snapshot.total_tokens;
    assert!(
        !assemble_context(&ContextBuildInput {
            limit_tokens: 2 * n + 1,
            ..input
        })
        .needs_compaction
    );
    assert!(
        assemble_context(&ContextBuildInput {
            limit_tokens: 2 * n,
            ..input
        })
        .needs_compaction
    );
    assert!(
        !assemble_context(&ContextBuildInput {
            limit_tokens: 1,
            lineage: &h[..6],
            ..input
        })
        .needs_compaction
    );
}

#[test]
fn tool_projection_keeps_exit_status_empty_output_and_truncation_distinct() {
    for (name, ok, uncertain, blob, summary, output, expected) in [
        (
            "exec",
            true,
            false,
            false,
            "命令退出码 0",
            "",
            "[成功]\n命令退出码 0",
        ),
        (
            "exec",
            false,
            false,
            false,
            "命令退出码 1",
            "",
            "[未成功]\n命令退出码 1",
        ),
        (
            "exec",
            false,
            false,
            true,
            "命令退出码 2",
            "err",
            "[未成功][输出已截断]\n命令退出码 2\nerr",
        ),
        (
            "read",
            true,
            false,
            true,
            "读取 a",
            "abc",
            "[成功][输出已截断]\nabc",
        ),
        (
            "edit",
            true,
            false,
            true,
            "写入 a",
            "写入 a",
            "[成功][差异预览已截断]\n写入 a",
        ),
        (
            "exec",
            false,
            true,
            false,
            "中断",
            "中断",
            "[结果不确定]\n中断",
        ),
    ] {
        let entry = serde_json::from_value(json!({
            "id":"e_00000002", "parent":"e_00000001", "ts":1, "type":"tool_result",
            "call_id":"t", "tool_name":name, "ok":ok, "uncertain":uncertain,
            "blob":blob.then_some("blobs/test.txt"), "summary":summary, "output":output
        }))
        .unwrap();
        let ctx = assemble_context(&ContextBuildInput {
            lineage: &[entry],
            ..Default::default()
        });
        let Some(PromptMessage::ToolResult { output, .. }) = ctx.wire_prompt.messages.last() else {
            panic!("missing tool result")
        };
        assert_eq!(output, expected);
    }
}
