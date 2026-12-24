//! JSONL v1 recovery and branch-local projections. Storage owns all writes.
use serde_json::{from_slice, Value};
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
    let mut offset = 0;
    for line_number in 1.. {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let byte_offset = offset;
        offset += line.len();
        if report.fatal_error.is_some() || line.iter().all(u8::is_ascii_whitespace) {
            if let Some(tail) = &mut report.corrupt_tail {
                tail.raw_line.extend_from_slice(&line);
            }
            continue;
        }
        // A subsequent nonblank line makes a candidate tail a regular skipped line.
        report.corrupt_tail = None;
        let error = match report.parse_line(&line) {
            Ok(None) => continue,
            Ok(Some(error)) => error,
            Err(e) => {
                // A field type error can mask a later syntax error or incomplete value.
                if !e.is_data() || from_slice::<Value>(&line).is_err() {
                    report.corrupt_tail = Some(CorruptTail {
                        line_number,
                        byte_offset,
                        raw_line: std::mem::take(&mut line),
                    });
                }
                e.to_string()
            }
        };
        let skipped = SkippedLine { line_number, error };
        report.skipped_lines.push(skipped);
    }
    if let Some(tail) = &report.corrupt_tail {
        report.skipped_lines.pop();
        offset = tail.byte_offset;
    }
    report.clean_truncate_offset = offset;
    if report.tree.entries.is_empty() {
        report.fatal_error.get_or_insert(SessionError::MissingRoot);
    }
    Ok(report)
}

impl ParseReport {
    fn parse_line(&mut self, line: &[u8]) -> serde_json::Result<Option<String>> {
        use SessionError::*;
        // A future header may not even have the fields required by SessionEntry v1.
        if self.tree.entries.is_empty() {
            let h: Value = from_slice(line)?;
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
        Ok(self.insert(from_slice(line)?))
    }

    fn insert(&mut self, mut entry: SessionEntry) -> Option<String> {
        entry.synthetic = None; // Only project_lineage may mark a temporary result.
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
    pub fn consumed_inputs(&self) -> impl Iterator<Item = &String> {
        self.entries.iter().filter_map(|e| e.input_id.as_ref())
    }
    pub fn root_id(&self) -> Option<&str> {
        self.entries.first().map(|e| e.id.as_str())
    }
    pub fn children(&self, id: &str) -> &[String] {
        self.children.get(id).map_or(&[], Vec::as_slice)
    }
    pub fn leaf_ids(&self) -> Vec<&str> {
        let ids = self.entries.iter().map(|e| e.id.as_str());
        ids.filter(|id| self.children(id).is_empty()).collect()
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
        let unused = |id: &String| !self.index.contains_key(id);
        let mut ids = (0..=u32::MAX).map(format_entry_id).filter(unused);
        while let Some(entry) = path.next() {
            match entry.entry_type {
                ToolResult => out.unmatched_results.push(entry.id.clone()),
                _ => out.entries.push(entry.clone()),
            }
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
                    synthetic: Some(true),
                    uncertain: Some(true),
                    summary: Some("会话中断，工具执行结果不确定。请先核实实际状态。".into()),
                    ..empty_entry()
                });
            }
        }
        for i in 1..out.entries.len() {
            out.entries[i].parent = Some(out.entries[i - 1].id.clone());
        }
        Ok(out)
    }
}

// Records with required fields (e.g. entry type) cannot derive Default.
// Keep the remaining fields explicit so contract changes still fail to compile.
macro_rules! with_defaults {
    ($ty:ident { $($init:tt)* } default { $($field:ident),+ $(,)? }) => {
        $ty { $($init)* $($field: Default::default(),)+ }
    };
}
pub(crate) use with_defaults;
pub(crate) fn empty_entry() -> SessionEntry {
    with_defaults! {
        SessionEntry { entry_type: Meta, }
        default {
            id, ts, parent, v, reparented_from, title, workspace, provider, model, turn_index, text, items,
            thought, tool_calls, call_id, tool_name, executed_call, skipped, ok, summary, output, duration_ms, blob,
            interrupted, synthetic, uncertain, context, usage, hook_applied, changes, peer_track, branch_label, checkpoint, queued_kind, input_id,
        }
    }
}
