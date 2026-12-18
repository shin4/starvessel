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
    let ctx = ToolEvalContext {
        rules,
        ..Default::default()
    };
    assemble_context(&ContextBuildInput {
        base_system: base,
        before_prompt_rules: &evaluate_before_prompt(&ctx),
        pinned_notes: &notes.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        sticky_prefix: previous.map(|v| &v.sticky_prefix),
        previous_snapshot: previous.map(|v| &v.snapshot),
        ..Default::default()
    })
}

#[test]
fn prefix_never_changes_deltas_are_idempotent_even_after_reverting() {
    let a = view("系统\nA", &[rule("x", "甲")], &["原文"], None);
    assert!(a.system_deltas.is_empty());
    assert_eq!(a.sticky_prefix.initial_rule_ids, ["x"]);
    assert_eq!(a.sticky_prefix.initial_notes, ["原文"]);
    assert_eq!(a.wire_prompt.system_segments.len(), 2);
    assert!(a.wire_prompt.system_segments.iter().all(|s| s.cacheable));
    let next = [rule("x", "乙"), rule("y", "丙")];
    let b = view("系统 B", &next, &["新增"], Some(&a));
    assert_eq!(b.snapshot.buckets[1].detail_count, Some(3));
    let delta = b.system_deltas.join("\n");
    for value in ["乙", "丙", "新增", "原文", "系统 B"] {
        assert!(delta.contains(value));
    }
    assert_eq!(b.wire_prompt.system_deltas, b.system_deltas);
    assert!(b
        .snapshot
        .turn_deltas
        .iter()
        .any(|d| d.label.contains("规则")));
    let c = view("系统 B", &next, &["新增"], Some(&b));
    assert_eq!(b.sticky_prefix, c.sticky_prefix);
    assert!(c.snapshot.turn_deltas.is_empty());
    let d = view("系统\nA", &[rule("x", "甲")], &["原文"], Some(&c));
    assert!(d.system_deltas.starts_with(&b.system_deltas));
    assert!(d.system_deltas.len() > b.system_deltas.len());
    assert_eq!(d.snapshot.buckets[1].detail_count, Some(2));
    for v in [&b, &c, &d] {
        assert_eq!(a.wire_prompt.system_segments, v.wire_prompt.system_segments);
        let segments: Vec<_> = v.wire_prompt.system().collect();
        assert_eq!(segments.len(), 2 + v.system_deltas.len());
        assert!(segments.starts_with(&a.wire_prompt.system().collect::<Vec<_>>()));
        for (segment, delta) in segments[2..].iter().zip(&v.system_deltas) {
            assert_eq!(*segment, (delta.as_str(), false));
        }
        assert_eq!(
            v.snapshot.total_tokens,
            a.snapshot.total_tokens
                + v.system_deltas
                    .iter()
                    .map(|s| estimate_tokens(s))
                    .sum::<u64>()
        );
    }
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
        ToolResult{call_id,tool_name,output},ToolResult{output: summary,..},User(steer),User(next)
    ] if q=="读文件" && *thought == h[3].thought && tool_calls.len()==2 &&
        call_id=="r" && tool_name=="read" && output=="fn main() {}" && summary=="两个文件" &&
        steer=="改用中文" && next=="继续"));
}

#[test]
fn safe_cut_keeps_pairs_and_summary_is_not_a_causal_entry() {
    let h = history();
    let original = h.clone();
    assert!(select_compaction_slice(&h[..6], 1).is_none());
    let plan = select_compaction_slice(&h, 2).unwrap();
    assert_eq!(plan.kept_tail_start, 6);
    assert_eq!(plan.older_entries, h[2..6]);
    let messages = plan.compaction_prompt.messages;
    assert_eq!(messages.len(), 5);
    assert!(matches!(&messages[3],PromptMessage::ToolResult{call_id, ..} if call_id=="f"));
    assert!(matches!(&messages[4], PromptMessage::User(q) if q.contains("精简")));
    let before = assemble_context(&ContextBuildInput {
        lineage: &h,
        ..Default::default()
    });
    let v = assemble_context(&ContextBuildInput {
        lineage: &h,
        previous_snapshot: Some(&before.snapshot),
        compaction_summary: Some("查过了"),
        compacted_before_id: Some(&h[6].id),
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
            compacted_before_id: Some(invalid),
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
