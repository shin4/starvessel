//! JSONL v1 recovery and branch-local projections. Storage owns all writes.
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead};
use sv_types::{SessionEntry, SessionEntryType::*};
use thiserror::Error;

pub fn format_entry_id(random_u32: u32) -> String {
    format!("e_{random_u32:08x}")
}

pub fn is_valid_entry_id(id: &str) -> bool {
    let hex = |b| matches!(b, b'0'..=b'9' | b'a'..=b'f');
    id.len() == 10 && id.starts_with("e_") && id[2..].bytes().all(hex)
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PathRelError {
    #[error("工作区路径必须是相对路径")]
    Absolute,
    #[error("工作区路径不得包含上级目录")]
    Traversal,
    #[error("工作区路径无效")]
    Invalid,
}

pub fn normalize_workspace_rel_path(path: &str) -> Result<String, PathRelError> {
    if path.is_empty() || path.contains('\0') {
        return Err(PathRelError::Invalid);
    }
    if path.starts_with(['/', '\\']) {
        return Err(PathRelError::Absolute);
    }
    let mut parts = Vec::new();
    for part in path.split(['/', '\\']) {
        match part.trim_end_matches(' ') {
            ".." => return Err(PathRelError::Traversal),
            "" | "." => continue,
            _ if part.as_bytes().get(1) == Some(&b':') => return Err(PathRelError::Absolute),
            _ => parts.push(part),
        }
    }
    if parts.is_empty() {
        parts.push(".");
    }
    Ok(parts.join("/"))
}

#[derive(Debug, Default)]
pub struct ParseReport {
    pub tree: SessionTree,
    pub meta_entries: Vec<SessionEntry>,
    pub skipped_lines: Vec<SkippedLine>,
    pub reparented: Vec<ReparentRecord>,
    pub fatal_error: Option<SessionError>,
    pub corrupt_tail: Option<CorruptTail>,
    /// Truncate only with a corrupt tail, after backing up its bytes. Otherwise EOF.
    pub clean_truncate_offset: usize,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SessionError {
    #[error("首条记录必须是无父节点的 session_meta")]
    MissingRoot,
    #[error("session_meta 缺少版本号 v")]
    MissingVersion,
    #[error("不支持的会话版本 v{0}")]
    UnsupportedVersion(u64),
}

#[derive(Debug)]
pub struct CorruptTail {
    pub line_number: usize,
    pub byte_offset: usize,
    /// Exact suffix, including line endings, trailing blanks and partial UTF-8.
    pub raw_line: Vec<u8>,
}

#[derive(Debug)]
pub struct SkippedLine {
    pub line_number: usize,
    pub error: String,
}

#[derive(Debug)]
pub struct ReparentRecord {
    pub entry_id: String,
    pub original_parent: String,
    pub new_parent: String,
}

#[derive(Debug, Default)]
pub struct SessionTree {
    entries: Vec<SessionEntry>,
    // None reserves a metadata ID without making it a possible parent.
    index: HashMap<String, Option<usize>>,
    children: HashMap<String, Vec<String>>,
}

pub fn parse_jsonl(input: &str) -> ParseReport {
    parse_jsonl_reader(input.as_bytes()).expect("reading a byte slice cannot fail")
}

pub fn parse_jsonl_reader<R: BufRead>(mut reader: R) -> io::Result<ParseReport> {
    let mut report = ParseReport::default();
    let mut line = Vec::new();
    let (mut line_number, mut offset) = (0, 0);
    let mut pending: Option<(CorruptTail, SkippedLine)> = None;
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        line_number += 1;
        let byte_offset = offset;
        offset += line.len();
        if report.fatal_error.is_some() || line.iter().all(u8::is_ascii_whitespace) {
            if let Some((tail, _)) = &mut pending {
                tail.raw_line.extend_from_slice(&line);
            }
            continue;
        }
        // Only a subsequent nonblank line distinguishes a middle error from a tail.
        if let Some((_, skipped)) = pending.take() {
            report.skipped_lines.push(skipped);
        }
        let skipped = |error| SkippedLine { line_number, error };
        let error = match report.parse_line(&line) {
            Ok(Some(entry)) => report.insert(entry),
            Ok(None) => continue,
            // A field type error can mask a later syntax error or incomplete value.
            Err(e) if e.is_data() && serde_json::from_slice::<serde_json::Value>(&line).is_ok() => {
                Some(e.to_string())
            }
            Err(e) => {
                let tail = CorruptTail {
                    line_number,
                    byte_offset,
                    raw_line: std::mem::take(&mut line),
                };
                pending = Some((tail, skipped(e.to_string())));
                continue;
            }
        };
        if let Some(error) = error {
            report.skipped_lines.push(skipped(error));
        }
    }
    report.clean_truncate_offset = pending.as_ref().map_or(offset, |(t, _)| t.byte_offset);
    report.corrupt_tail = pending.map(|(tail, _)| tail);
    if report.tree.entries.is_empty() {
        report.fatal_error.get_or_insert(SessionError::MissingRoot);
    }
    Ok(report)
}

impl ParseReport {
    fn parse_line(&mut self, line: &[u8]) -> serde_json::Result<Option<SessionEntry>> {
        use SessionError::*;
        // A future header may not even have the fields required by SessionEntry v1.
        if self.tree.entries.is_empty() {
            let h: serde_json::Value = serde_json::from_slice(line)?;
            self.fatal_error = match (h["type"].as_str(), h["v"].as_u64()) {
                (Some("session_meta"), Some(1)) if h["parent"].is_null() => None,
                (Some("session_meta"), None) => Some(MissingVersion),
                (Some("session_meta"), Some(v)) if v != 1 => Some(UnsupportedVersion(v)),
                _ => Some(MissingRoot),
            };
            if self.fatal_error.is_some() {
                return Ok(None);
            }
        }
        serde_json::from_slice(line).map(Some)
    }

    fn insert(&mut self, mut entry: SessionEntry) -> Option<String> {
        let tree = &mut self.tree;
        if !tree.entries.is_empty() && entry.entry_type == SessionMeta {
            return Some("重复的 session_meta".into());
        }
        let id = &entry.id;
        if !is_valid_entry_id(id) || tree.index.contains_key(id) {
            return Some(format!("无效或重复的记录 ID {id}"));
        }
        if entry.entry_type == Meta {
            tree.index.insert(id.clone(), None);
            self.meta_entries.push(entry);
            return None;
        }
        if let Some(previous) = tree.entries.last() {
            let parent = entry.parent.get_or_insert_with(|| previous.id.clone());
            if tree.get(parent).is_none() {
                let original = std::mem::replace(parent, previous.id.clone());
                entry.reparented_from = Some(original.clone());
                self.reparented.push(ReparentRecord {
                    entry_id: id.clone(),
                    original_parent: original,
                    new_parent: parent.clone(),
                });
            }
            let children = tree.children.entry(parent.clone()).or_default();
            children.push(id.clone());
        }
        tree.index.insert(id.clone(), Some(tree.entries.len()));
        tree.entries.push(entry);
        None
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum TreeError {
    #[error("因果树中没有记录 {0}")]
    NotFound(String),
}

#[derive(Debug, PartialEq, Eq)]
pub struct ForkTarget {
    pub parent_id: String,
}

#[derive(Debug, Default)]
pub struct ProjectedLineage {
    pub entries: Vec<SessionEntry>,
    pub repairs: Vec<SyntheticToolRepair>,
    pub unmatched_results: Vec<String>,
}

#[derive(Debug)]
pub struct SyntheticToolRepair {
    pub assistant_id: String,
    pub call_id: String,
    pub result_id: String,
}

impl SessionTree {
    pub fn get(&self, id: &str) -> Option<&SessionEntry> {
        self.index.get(id)?.map(|i| &self.entries[i])
    }

    pub fn root_id(&self) -> Option<&str> {
        self.entries.first().map(|e| e.id.as_str())
    }

    pub fn children(&self, id: &str) -> &[String] {
        self.children.get(id).map_or(&[], Vec::as_slice)
    }

    pub fn leaf_ids(&self) -> Vec<&str> {
        self.entries
            .iter()
            .filter(|e| self.children(&e.id).is_empty())
            .map(|e| e.id.as_str())
            .collect()
    }

    pub fn fork_from(&self, id: &str) -> Result<ForkTarget, TreeError> {
        let entry = self.get(id).ok_or_else(|| TreeError::NotFound(id.into()))?;
        let parent_id = entry.id.clone();
        Ok(ForkTarget { parent_id })
    }

    pub fn lineage_to(&self, leaf_id: &str) -> Result<Vec<&SessionEntry>, TreeError> {
        let mut path = Vec::new();
        let mut next = Some(leaf_id);
        while let Some(id) = next {
            let entry = self.get(id).ok_or_else(|| TreeError::NotFound(id.into()))?;
            path.push(entry);
            next = entry.parent.as_deref();
        }
        path.reverse();
        Ok(path)
    }

    /// Only adjacent results on this branch can settle an assistant's calls.
    pub fn project_lineage(&self, leaf_id: &str) -> Result<ProjectedLineage, TreeError> {
        let mut out = ProjectedLineage::default();
        let mut path = self.lineage_to(leaf_id)?.into_iter().peekable();
        let mut ids = (0..=u32::MAX)
            .map(format_entry_id)
            .filter(|id| !self.index.contains_key(id));
        while let Some(entry) = path.next() {
            if entry.entry_type == ToolResult {
                out.unmatched_results.push(entry.id.clone());
                continue;
            }
            out.entries.push(entry.clone());
            if entry.entry_type != Assistant {
                continue;
            }
            let calls = entry.tool_calls.as_deref().unwrap_or_default();
            let mut pending: HashSet<_> = calls.iter().map(|c| &c.id).collect();
            while let Some(result) = path.next_if(|e| e.entry_type == ToolResult) {
                if result.call_id.as_ref().is_some_and(|id| pending.remove(id)) {
                    out.entries.push(result.clone());
                } else {
                    out.unmatched_results.push(result.id.clone());
                }
            }
            for call in calls.iter().filter(|c| pending.remove(&c.id)) {
                let id = ids.next().expect("exhausted JSONL v1 IDs");
                out.repairs.push(SyntheticToolRepair {
                    assistant_id: entry.id.clone(),
                    call_id: call.id.clone(),
                    result_id: id.clone(),
                });
                out.entries.push(SessionEntry {
                    id,
                    ts: entry.ts,
                    entry_type: ToolResult,
                    turn_index: entry.turn_index,
                    call_id: Some(call.id.clone()),
                    tool_name: Some(call.name.clone()),
                    ok: Some(false),
                    interrupted: Some(true),
                    uncertain: Some(true),
                    summary: Some("会话中断，工具执行结果不确定。请先核实实际状态。".into()),
                    parent: None,
                    v: None,
                    reparented_from: None,
                    title: None,
                    workspace: None,
                    model: None,
                    text: None,
                    items: None,
                    thought: None,
                    tool_calls: None,
                    output: None,
                    duration_ms: None,
                    blob: None,
                    context: None,
                    usage: None,
                    hook_applied: None,
                    changes: None,
                    peer_track: None,
                    branch_label: None,
                });
            }
        }
        for i in 1..out.entries.len() {
            out.entries[i].parent = Some(out.entries[i - 1].id.clone());
        }
        Ok(out)
    }
}
