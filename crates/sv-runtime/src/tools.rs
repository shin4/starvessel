//! File tools for an authorized workspace. The host resolves policy before dispatch.
use crate::diff::{compute_unified_diff, FileDiff};
use crate::path_facts::{open_file, relative, verify_within_workspace_on_open};
use crate::process::ExecSpec;
use crate::storage::{write_checked, SessionStore, BLOB_SPILL_THRESHOLD};
use crate::undo::{walk, UndoManager, LARGE_FILE_NOTICE, MAX_UNDO_FILE_BYTES};
use crate::{check_id, Result};
use grep_regex::RegexMatcher;
use grep_searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};
use ignore::overrides::OverrideBuilder;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use sv_types::PathFacts;

pub use crate::RuntimeError as ToolError;

#[derive(Debug)]
pub struct ToolOutput {
    pub text: String,
    pub blob: Option<String>,
    pub diff: Option<FileDiff>,
    pub notice: Option<&'static str>,
}

pub struct WorkspaceTools<'a> {
    root: PathBuf,
    store: &'a SessionStore,
    session: &'a str,
    turn: &'a str,
    confirmed: Option<&'a PathFacts>,
}

impl<'a> WorkspaceTools<'a> {
    pub fn new(
        root: &Path,
        store: &'a SessionStore,
        session: &'a str,
        turn: &'a str,
    ) -> Result<Self> {
        check_id(session)?;
        check_id(turn)?;
        Ok(Self {
            root: root.canonicalize()?,
            store,
            session,
            turn,
            confirmed: None,
        })
    }

    /// Scope a desktop confirmation to the exact target that was shown.
    pub fn with_confirmation(mut self, approved: &'a PathFacts) -> Self {
        self.confirmed = Some(approved);
        self
    }

    /// Configure an authorized command for run_exec. The host supplies loaded BYOK values.
    pub fn exec_command(&self, command: impl Into<String>) -> ExecSpec<'a> {
        let mut spec = ExecSpec::new(&self.root, command);
        spec.store = Some((self.store, self.session));
        spec
    }

    fn verify(&self, requested: &str) -> Result<PathFacts> {
        let facts = verify_within_workspace_on_open(requested, &self.root, &self.store.home)?;
        if !Path::new(&facts.canonical).starts_with(&self.root) {
            return Err(ToolError::OutsideWorkspace);
        }
        Ok(facts)
    }

    fn output(&self, mut text: String, mut diff: Option<FileDiff>) -> Result<ToolOutput> {
        let content = diff.as_mut().map_or(&mut text, |d| &mut d.unified);
        let blob = self
            .store
            .spill_blob_if_large(self.session, content.as_bytes(), "txt")?;
        if blob.is_some() {
            content.truncate(content.floor_char_boundary(BLOB_SPILL_THRESHOLD));
        }
        Ok(ToolOutput {
            text,
            blob,
            diff,
            notice: None,
        })
    }

    pub fn read(&self, path: &str) -> Result<ToolOutput> {
        let mut text = String::new();
        open_file(Path::new(&self.verify(path)?.canonical))?.read_to_string(&mut text)?;
        self.output(text, None)
    }

    pub fn write(&mut self, path: &str, text: &str) -> Result<ToolOutput> {
        self.change(path, None, text)
    }

    /// Exact, unique replacement. Ambiguity requires a more specific edit.
    pub fn edit(&mut self, path: &str, old: &str, new: &str) -> Result<ToolOutput> {
        self.change(path, Some(old), new)
    }

    fn change(&mut self, path: &str, old: Option<&str>, new: &str) -> Result<ToolOutput> {
        let confirmation = self.confirmed.take();
        let facts = self.verify(path)?;
        if confirmation.is_some_and(|approved| *approved != facts) {
            return Err(ToolError::OutsideWorkspace);
        }
        let rel = facts
            .relative_to_workspace
            .as_deref()
            .ok_or(ToolError::OutsideWorkspace)?;
        let target = Path::new(&facts.canonical);
        if facts.is_config_path && confirmation.is_none() {
            return Err(ToolError::ConfirmationRequired("修改配置文件需要确认"));
        }
        let mut before = String::new();
        if facts.exists {
            let mut file = open_file(target)?;
            if file.metadata()?.len() > MAX_UNDO_FILE_BYTES && confirmation.is_none() {
                return Err(ToolError::ConfirmationRequired(LARGE_FILE_NOTICE));
            }
            file.read_to_string(&mut before)?;
        }
        let after = match old {
            Some(old) if old.is_empty() || before.matches(old).count() != 1 => {
                return Err(ToolError::Invalid("待替换内容必须恰好匹配一处"))
            }
            Some(old) => before.replacen(old, new, 1),
            None => new.to_owned(),
        };
        let diff = compute_unified_diff(rel, &before, &after);
        let undo = UndoManager::new(self.store.sessions_dir());
        let backup = undo.backup_before_edit(self.session, self.turn, &self.root, rel)?;
        let bytes = after.as_bytes();
        write_checked(target, bytes, || Ok(self.verify(path)? == facts))?;
        undo.record_after_edit(self.session, self.turn, &self.root, rel, Some(bytes))?;
        let summary = format!("{rel} +{} -{}", diff.added, diff.removed);
        let mut output = self.output(summary, Some(diff))?;
        output.notice = backup.notice;
        Ok(output)
    }

    /// Search with a regular expression, omitting binary files and ignored paths.
    pub fn grep(&self, path: &str, pattern: &str) -> Result<ToolOutput> {
        let matcher = RegexMatcher::new(pattern)?;
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .build();
        self.visit(path, |rel, target, out| {
            let sink = Lossy(|line, text| {
                writeln!(out, "{rel}:{line}:{}", text.trim_end())?;
                Ok(true)
            });
            searcher.search_file(&matcher, &open_file(target)?, sink)?;
            Ok(())
        })
    }

    pub fn find(&self, path: &str, glob: &str) -> Result<ToolOutput> {
        let matcher = OverrideBuilder::new(&self.root).add(glob)?.build()?;
        self.visit(path, |rel, _, out| {
            if matcher.matched(rel, false).is_whitelist() {
                writeln!(out, "{rel}")?;
            }
            Ok(())
        })
    }

    fn visit(
        &self,
        path: &str,
        mut visit: impl FnMut(&str, &Path, &mut Vec<u8>) -> Result<()>,
    ) -> Result<ToolOutput> {
        let mut out = Vec::new();
        for entry in walk(Path::new(&self.verify(path)?.canonical)) {
            let file = entry?;
            if file.file_type().is_some_and(|t| t.is_file()) {
                let rel = relative(file.path(), &self.root)?;
                let facts = self.verify(&rel)?;
                visit(&rel, Path::new(&facts.canonical), &mut out)?;
            }
        }
        self.output(String::from_utf8(out).expect("UTF-8 结果"), None)
    }
}
