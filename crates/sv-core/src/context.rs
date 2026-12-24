//! Branch-local projection. Only the caller can persist a summary or change a branch.
use crate::rules::{rule_text, Hook};
use estimate_tokens as tokens;
use sv_types::{ContextBucketKey::*, SessionEntryType::*, *};
use PromptMessage as Msg;

/// Approximate one token per CJK scalar and one per four ASCII bytes.
pub fn estimate_tokens(text: &str) -> u64 {
    let ascii = text.bytes().filter(u8::is_ascii).count() as u64;
    text.chars().count() as u64 - ascii + ascii.div_ceil(4)
}
pub use sv_types::{LlmMessage as PromptMessage, SystemSegment as PromptSegment};

fn tool_output(e: &SessionEntry, name: &str) -> String {
    let status = match e.ok {
        _ if e.uncertain == Some(true) || e.interrupted == Some(true) => "结果不确定",
        Some(true) => "成功",
        Some(false) => "未成功",
        None => "状态未知",
    };
    let summary = e.summary.as_deref().unwrap_or_default();
    let body = e.output.as_deref().unwrap_or_default();
    let truncation = match (e.blob.is_some(), tools::access(name)) {
        (false, _) => "",
        (_, Some(tools::Access::Write)) => "[差异预览已截断]",
        _ => "[输出已截断]",
    };
    let mut text = format!("[{status}]{truncation}");
    let include = body.is_empty() || name == "exec" || e.ok != Some(true);
    let header = (include && summary != body).then_some(summary);
    for part in header.into_iter().chain([body]) {
        if !part.is_empty() {
            text.push('\n');
            text.push_str(part);
        }
    }
    text
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WirePrompt {
    pub system_segments: Vec<PromptSegment>,
    pub messages: Vec<PromptMessage>,
    pub system_deltas: Vec<String>,
}
impl WirePrompt {
    /// Deltas are already anchored in messages.
    pub fn system(&self) -> impl Iterator<Item = (&str, bool)> {
        self.system_segments
            .iter()
            .map(|s| (s.text.as_str(), s.cacheable))
    }
    pub(crate) fn segment(&mut self, text: String, cacheable: bool) {
        self.system_segments.push(PromptSegment { text, cacheable });
    }
    fn project(&mut self, entries: &[SessionEntry], mut buckets: Option<&mut [ContextBucketItem]>) {
        let mut calls: &[ToolCallItem] = &[];
        for e in entries {
            let label = match e.entry_type {
                Steer => "插话",
                FollowUp => "续做",
                User => "对话",
                Feedback => "执行反馈",
                Assistant => "回复",
                ToolResult => {
                    let Some(call_id) = &e.call_id else { continue };
                    let proposal = calls.iter().find(|c| c.id == *call_id);
                    let call = e.executed_call.as_ref().or(proposal);
                    let name = e.tool_name.as_ref().or_else(|| call.map(|c| &c.name));
                    let tool_name = name.cloned().unwrap_or_default();
                    let output = tool_output(e, &tool_name);
                    if let Some(b) = &mut buckets {
                        let path = call.and_then(|c| c.args["path"].as_str()).unwrap_or("");
                        let label = format!("{tool_name} {} {}", preview(path), preview(&output));
                        b[2].tokens += tokens(&output);
                        b[2].preview.push(label);
                    }
                    self.messages.push(Msg::ToolResult {
                        id: call_id.clone(),
                        name: tool_name,
                        output,
                    });
                    continue;
                }
                _ => continue,
            };
            let text = e.text.clone().unwrap_or_default();
            if let Some(b) = &mut buckets {
                b[3].tokens += tokens(&text);
                b[3].preview.push(format!("{label}：{}", preview(&text)));
            }
            if e.entry_type != Assistant {
                self.messages.push(Msg::User(text));
                continue;
            }
            calls = e.tool_calls.as_deref().unwrap_or_default();
            if let Some(b) = &mut buckets {
                for c in calls {
                    b[2].tokens += tokens(&c.name) + tokens(&c.args.to_string());
                }
                if let Some(t) = &e.thought {
                    b[3].tokens += t.summary.as_deref().map_or(0, tokens);
                    b[3].tokens += t.opaque.as_ref().map_or(0, |o| tokens(&o.payload));
                }
            }
            self.messages.push(Msg::Assistant {
                text,
                thought: e.thought.clone(),
                tool_calls: calls.to_vec(),
            });
        }
    }
}
pub use sv_types::StickyPrefix;
type Changes = Vec<(ContextBucketKey, String)>;
// Keep each configuration field and its default together.
macro_rules! config {
    ($(#[$attr:meta])* pub struct $name:ident $(<$lt:lifetime>)? {
        $($(#[$doc:meta])* $field:ident: $ty:ty = $value:expr,)+
    }) => {
        $(#[$attr])*
        pub struct $name $(<$lt>)? { $($(#[$doc])* pub $field: $ty,)+ }
        impl $(<$lt>)? Default for $name $(<$lt>)? {
            fn default() -> Self { Self { $($field: $value,)+ } }
        }
    };
}
pub(crate) use config;
config! {
    #[derive(Debug, Clone, Copy)]
    pub struct ContextConfig {
        limit_tokens: u64 = 128_000, compact_threshold_ratio: f64 = 0.85,
    }
}
config! {
    pub struct ContextBuildInput<'a> {
        base_system: &'a str = "", before_prompt_rules: &'a [Hook<'a>] = &[],
        pinned_notes: &'a [String] = &[], lineage: &'a [SessionEntry] = &[],
        compaction_summary: Option<&'a str> = None,
        /// Last summarized entry, always a durable id on the current branch.
        compacted_up_to_id: Option<&'a str> = None, sticky_prefix: Option<&'a StickyPrefix> = None,
        previous_snapshot: Option<&'a ContextSnapshot> = None,
        last_usage: Option<&'a TokenUsage> = None,
        limit_tokens: u64 = ContextConfig::default().limit_tokens,
        compact_threshold_ratio: f64 = ContextConfig::default().compact_threshold_ratio,
    }
}
#[derive(Debug)]
pub struct ContextView {
    pub sticky_prefix: StickyPrefix,
    pub snapshot: ContextSnapshot,
    pub entry_context: EntryContext,
    pub needs_compaction: bool,
    pub wire_prompt: WirePrompt,
}

fn render(rules: &[(String, String)], notes: &[String]) -> String {
    let lines = rules.iter().map(|(id, text)| format!("规则 {id}：{text}"));
    let lines: Vec<_> = lines.chain(notes.iter().cloned()).collect();
    lines.join("\n")
}
fn update(input: &ContextBuildInput) -> (StickyPrefix, Changes) {
    let rule = |h: &Hook| (h.rule.id.clone(), rule_text(h.rule).to_owned());
    let rules: Vec<_> = input.before_prompt_rules.iter().map(rule).collect();
    let (notes, system) = (input.pinned_notes, input.base_system);
    let mut lines = vec![];
    let Some(mut p) = input.sticky_prefix.cloned() else {
        let initial_rules_and_notes = render(&rules, notes);
        let prefix = StickyPrefix {
            base_system: system.into(),
            initial_rules_and_notes,
            active_notes: notes.to_vec(),
            active_system: system.into(),
            active_rules: rules,
            ..Default::default()
        };
        return (prefix, lines);
    };
    if p.active_system != system {
        lines.push((System, format!("更新系统设定：{system}")));
        p.active_system = system.into();
    }
    for (id, old) in &p.active_rules {
        if !rules.iter().any(|(key, _)| key == id) {
            lines.push((RulesAndNotes, format!("撤销规则 {id}：{old}")));
        }
    }
    for (id, text) in rules.iter().filter(|r| !p.active_rules.contains(r)) {
        lines.push((RulesAndNotes, format!("更新规则 {id}：{text}")));
    }
    for note in p.active_notes.iter().filter(|n| !notes.contains(n)) {
        lines.push((RulesAndNotes, format!("让 AI 记住（移除）：{note}")));
    }
    for note in notes.iter().filter(|n| !p.active_notes.contains(n)) {
        lines.push((RulesAndNotes, format!("让 AI 记住（新增）：{note}")));
    }
    (p.active_notes, p.active_rules) = (notes.to_vec(), rules);
    (p, lines)
}
fn compact(p: &mut StickyPrefix, summary: &str, older: &[SessionEntry]) -> String {
    if let Some((_, text)) = p.epoch.as_ref().filter(|(s, _)| s == summary) {
        return text.clone();
    }
    let visible =
        |e: &&SessionEntry| content(e) || e.entry_type == ToolResult && e.call_id.is_some();
    let count = older.iter().filter(visible).count();
    let dropped = count.saturating_sub(p.dropped_messages);
    p.dropped_messages = count;
    p.batches.retain_mut(|(at, _)| {
        *at = at.saturating_sub(dropped);
        *at > 0
    });
    p.sent_base_msgs = p.sent_base_msgs.saturating_sub(dropped);
    let mut text = format!("此前摘要：{summary}");
    if p.active_system != p.base_system {
        text += &format!("\n更新系统设定：{}", p.active_system);
    }
    let active = render(&p.active_rules, &p.active_notes);
    if !active.is_empty() {
        text += &format!("\n现行规则和「让 AI 记住」仅限：\n{active}");
    } else if !p.initial_rules_and_notes.is_empty() {
        text += "\n规则和「让 AI 记住」已清空。";
    }
    p.epoch = Some((summary.into(), text.clone()));
    text
}

fn content(e: &SessionEntry) -> bool {
    matches!(e.entry_type, Assistant | User | Steer | FollowUp | Feedback)
}
fn cut(entries: &[SessionEntry], keep: usize) -> Option<usize> {
    let start = |&i: &usize| match entries[i].entry_type {
        User | FollowUp | Steer | Feedback => true,
        Assistant => i > 0 && entries[i - 1].entry_type == ToolResult,
        _ => false,
    };
    let starts = (0..entries.len()).rev().filter(start);
    let i = std::iter::once(entries.len()).chain(starts).nth(keep)?;
    entries[..i].iter().any(content).then_some(i)
}
#[derive(Debug)]
pub struct CompactionPlan {
    pub compacted_up_to_id: String,
    pub compaction_prompt: WirePrompt,
}
pub fn select_compaction_slice(lineage: &[SessionEntry], keep: usize) -> Option<CompactionPlan> {
    let older = &lineage[..cut(lineage, keep)?];
    let anchor = older.iter().rfind(|e| e.synthetic != Some(true))?;
    let mut compaction_prompt = WirePrompt::default();
    compaction_prompt.project(older, None);
    compaction_prompt.messages.push(PromptMessage::User(
        "请精简以上记录，保留目标、约束、已完成的操作、错误和待办。不要执行工具。".into(),
    ));
    Some(CompactionPlan {
        compacted_up_to_id: anchor.id.clone(),
        compaction_prompt,
    })
}
fn bucket(key: ContextBucketKey, label: &str) -> ContextBucketItem {
    crate::tree::with_defaults! {
        ContextBucketItem { key, label: label.into(), } default { tokens, detail_count, preview }
    }
}
fn preview(s: &str) -> String {
    s.chars().take(80).collect()
}

pub fn cut_index(entries: &[SessionEntry], id: &str) -> Option<usize> {
    let anchor = |e: &SessionEntry| e.id == id && e.synthetic != Some(true);
    let mut end = entries.iter().position(anchor)? + 1;
    while entries.get(end).is_some_and(|e| e.synthetic == Some(true)) {
        end += 1;
    }
    (!entries.get(end).is_some_and(|e| e.entry_type == ToolResult)).then_some(end)
}

pub fn assemble_context(input: &ContextBuildInput) -> ContextView {
    let (mut p, delta) = update(input);
    let mut wire = WirePrompt::default();
    let mut buckets = vec![
        bucket(System, "系统设定"),
        bucket(RulesAndNotes, "我的常驻与规则"),
        bucket(FilesAndTools, "读过的文件与工具"),
        bucket(Conversation, "对话与执行记录"),
    ];
    let frozen = [&p.base_system, &p.initial_rules_and_notes];
    for (bucket, text) in buckets.iter_mut().zip(frozen) {
        if !text.is_empty() {
            bucket.tokens = tokens(text);
            wire.segment(text.clone(), true);
        }
    }
    buckets[0].preview.push(preview(&p.active_system));
    let rules = p.active_rules.iter().map(|(_, text)| text);
    buckets[1].preview = rules.chain(&p.active_notes).map(|s| preview(s)).collect();
    buckets[1].detail_count = Some(buckets[1].preview.len() as u32);

    let mut entries = input.lineage;
    let anchor = input.compacted_up_to_id;
    let boundary = anchor.and_then(|id| cut_index(entries, id));
    if let (Some(summary), Some(start)) = (input.compaction_summary, boundary) {
        if p.epoch.as_ref().is_none_or(|(s, _)| s != summary) {
            p.summary_as_message = entries[start..].iter().all(|e| !content(e));
        }
        let text = compact(&mut p, summary, &entries[..start]);
        entries = &entries[start..];
        buckets[3].tokens += tokens(&text);
        // A single overflowing request still needs a user message on the wire.
        if p.summary_as_message {
            wire.messages.push(PromptMessage::User(text));
        } else {
            wire.segment(text, false);
        }
    } else {
        p.epoch = None;
    }
    let offset = wire.messages.len();
    wire.project(entries, Some(&mut buckets));
    let n = wire.messages.len() - offset;
    if !delta.is_empty() {
        let mut at = n;
        while at > p.sent_base_msgs && matches!(wire.messages[offset + at - 1], Msg::User(_)) {
            at -= 1;
        }
        let last = p.batches.last().map_or(0, |b| b.0);
        p.batches.push((at.max(last), delta));
    }
    p.sent_base_msgs = n;
    if !p.batches.is_empty() {
        let mut base = wire.messages.split_off(offset).into_iter();
        for (at, lines) in &mut p.batches {
            // A tool result run always travels with its assistant, including on replay.
            let count = at.saturating_sub(n - base.len());
            wire.messages.extend(base.by_ref().take(count));
            while matches!(base.as_slice().first(), Some(Msg::ToolResult { .. })) {
                wire.messages.push(base.next().unwrap());
            }
            *at = n - base.len();
            let start = wire.system_deltas.len();
            for (key, line) in lines {
                buckets[*key as usize].tokens += tokens(line);
                wire.system_deltas.push(line.clone());
            }
            let text = wire.system_deltas[start..].join("\n");
            wire.messages.push(Msg::User(text));
        }
        wire.messages.extend(base);
    }
    let mut turn_deltas = vec![];
    let prev = input.previous_snapshot.map_or(&[][..], |s| &s.buckets);
    for b in &buckets {
        let old = prev.iter().find(|p| p.key == b.key);
        let tokens_delta = b.tokens as i64 - old.map_or(0, |p| p.tokens) as i64;
        if tokens_delta == 0 {
            continue;
        }
        let start = old.map_or(0, |p| p.preview.len());
        let label = if tokens_delta < 0 && input.compaction_summary.is_some() {
            format!("精简{}", b.label)
        } else if matches!(b.key, FilesAndTools | Conversation) && start < b.preview.len() {
            b.preview[start..].join("、")
        } else {
            b.label.clone()
        };
        turn_deltas.push(ContextDeltaItem {
            label,
            tokens_delta,
        });
    }
    let counts = std::array::from_fn(|i| buckets[i].tokens);
    let total_tokens = counts.iter().sum::<u64>();
    let cached = input.last_usage.and_then(|u| u.cached_read).unwrap_or(0);
    let (cached_tokens, limit_tokens) = (cached.min(total_tokens), input.limit_tokens);
    let threshold = limit_tokens as f64 * input.compact_threshold_ratio;
    ContextView {
        entry_context: EntryContext {
            buckets: counts,
            cached_tokens,
            limit_tokens: Some(limit_tokens),
            compacted_up_to_id: p.epoch.as_ref().and(anchor).map(String::from),
            system_preview: buckets[0].preview.first().cloned(),
            rules_preview: Some(buckets[1].preview.clone()),
        },
        sticky_prefix: p,
        snapshot: ContextSnapshot {
            buckets,
            total_tokens,
            limit_tokens,
            cached_tokens,
            cache_hit_ratio: cached_tokens as f64 / total_tokens.max(1) as f64,
            turn_deltas,
        },
        needs_compaction: total_tokens as f64 >= threshold && cut(entries, 1).is_some(),
        wire_prompt: wire,
    }
}
