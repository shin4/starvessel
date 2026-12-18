//! File tools for an authorized workspace. The host resolves policy before dispatch.
use crate::diff::{compute_unified_diff, FileDiff};
use crate::path_facts::{open_file, relative, verify_within_workspace_on_open};
use crate::process::{run_exec, ExecSpec};
use crate::storage::{write_checked, SessionStore, BLOB_SPILL_THRESHOLD};
use crate::undo::{walk, UndoManager, LARGE_FILE_NOTICE, MAX_UNDO_FILE_BYTES};
use crate::{check_id, Result};
use grep_regex::RegexMatcher;
use grep_searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};
use ignore::overrides::OverrideBuilder;
use serde::Deserialize;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use sv_types::{FileChangeItem, FileChangeSource, PathFacts, ToolCallItem};
use tokio::sync::watch;

pub use crate::RuntimeError as ToolError;

pub struct ToolDispatchRequest<'a> {
    pub workspace_root: &'a Path,
    pub store: &'a SessionStore,
    pub session_id: &'a str,
    pub turn_id: &'a str,
    pub call: &'a ToolCallItem,
    pub approved: Option<PathFacts>,
    pub byok_secrets: Vec<String>,
    pub scrub_wildcard_secrets: bool,
    pub shell_override: Option<String>,
    pub exec_timeout: Option<Duration>,
}

#[derive(Debug, Default)]
pub struct ToolExecution {
    pub ok: bool,
    pub summary: String,
    pub output: String,
    pub blob: Option<String>,
    pub file_change: Option<FileChangeItem>,
    pub notice: Option<&'static str>,
    pub duration_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase", deny_unknown_fields)]
enum ToolArgs {
    Read {
        path: String,
    },
    Write {
        path: String,
        #[serde(alias = "content")]
        text: String,
    },
    Edit {
        path: String,
        #[serde(alias = "old_text")]
        old: String,
        #[serde(alias = "new_text")]
        new: String,
    },
    Grep {
        #[serde(default = "workspace_path")]
        path: String,
        pattern: String,
    },
    Find {
        #[serde(default = "workspace_path")]
        path: String,
        #[serde(alias = "pattern")]
        glob: String,
    },
    Exec {
        command: String,
    },
}

fn workspace_path() -> String {
    ".".into()
}

fn required(value: &str) -> Result<&str> {
    if value.trim().is_empty() || value.contains('\0') {
        return Err(ToolError::Invalid("工具参数不能为空或包含空字符"));
    }
    Ok(value)
}

/// Dispatch a policy-approved call. The host serializes edits within a turn.
pub async fn dispatch_tool(
    req: ToolDispatchRequest<'_>,
    cancel: Option<watch::Receiver<bool>>,
    on_chunk: impl FnMut(&str) + Send,
) -> Result<ToolExecution> {
    let started = Instant::now();
    check_id(req.turn_id)?;
    let call = req.call;
    if !call.args.is_object() {
        return Err(ToolError::Invalid("工具参数必须是对象"));
    }
    let tagged = serde_json::json!({ (call.name.as_str()): call.args });
    let args: ToolArgs =
        serde_json::from_value(tagged).map_err(|_| ToolError::Invalid("工具名称或参数不合法"))?;
    let mut result = if let ToolArgs::Exec { command } = args {
        required(&command)?;
        let mut spec = ExecSpec::new(req.workspace_root, command);
        spec.store = Some((req.store, req.session_id));
        spec.byok_secrets = req.byok_secrets;
        spec.scrub_wildcard_secrets = req.scrub_wildcard_secrets;
        spec.shell = req.shell_override;
        if let Some(timeout) = req.exec_timeout {
            spec.timeout = timeout;
        }
        let out = run_exec(spec, cancel, on_chunk).await?;
        let summary = if out.cancelled {
            "命令已取消".into()
        } else if out.timed_out {
            "命令执行超时".into()
        } else if let Some(code) = out.exit_code {
            format!("命令退出码 {code}")
        } else {
            "命令被终止".into()
        };
        ToolExecution {
            ok: out.exit_code == Some(0) && !out.timed_out && !out.cancelled,
            summary,
            output: out.text,
            blob: out.blob,
            ..Default::default()
        }
    } else {
        let cancelled = move || {
            cancel
                .as_ref()
                .is_some_and(|rx| *rx.borrow())
                .then(|| ToolExecution {
                    ok: false,
                    summary: "操作已取消".into(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    ..Default::default()
                })
        };
        if let Some(out) = cancelled() {
            return Ok(out);
        }
        let root = req.workspace_root.to_owned();
        let session = req.session_id.to_owned();
        let turn = req.turn_id.to_owned();
        // File tools only need the on-disk paths, never the session index cache.
        let store = SessionStore::new(req.store.home.clone());
        let approved = req.approved;
        tokio::task::spawn_blocking(move || {
            // A queued cancellation must also skip workspace canonicalization.
            if let Some(out) = cancelled() {
                return Ok(out);
            }
            let mut tools = WorkspaceTools::new(&root, &store, &session, &turn)?;
            if let Some(facts) = &approved {
                tools = tools.with_confirmation(facts);
            }
            if let Some(out) = cancelled() {
                return Ok(out);
            }
            tools.dispatch_file(args)
        })
        .await
        .map_err(std::io::Error::other)??
    };
    result.duration_ms = started.elapsed().as_millis() as u64;
    Ok(result)
}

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
        self.change(path, None, text).map(|(_, output)| output)
    }

    /// Exact, unique replacement. Ambiguity requires a more specific edit.
    pub fn edit(&mut self, path: &str, old: &str, new: &str) -> Result<ToolOutput> {
        self.change(path, Some(old), new).map(|(_, output)| output)
    }

    fn dispatch_file(&mut self, args: ToolArgs) -> Result<ToolExecution> {
        let (summary, output) = match args {
            ToolArgs::Read { path } => (format!("读取 {path}"), self.read(required(&path)?)?),
            ToolArgs::Grep { path, pattern } => (
                format!("搜索 {path}"),
                self.grep(required(&path)?, required(&pattern)?)?,
            ),
            ToolArgs::Find { path, glob } => (
                format!("查找 {path}"),
                self.find(required(&path)?, required(&glob)?)?,
            ),
            ToolArgs::Write { path, text } => return self.dispatch_change(&path, None, &text),
            ToolArgs::Edit { path, old, new } => {
                return self.dispatch_change(&path, Some(&old), &new)
            }
            ToolArgs::Exec { .. } => unreachable!("exec runs asynchronously"),
        };
        Ok(ToolExecution {
            ok: true,
            summary,
            output: output.text,
            blob: output.blob,
            ..Default::default()
        })
    }

    fn dispatch_change(
        &mut self,
        path: &str,
        old: Option<&str>,
        new: &str,
    ) -> Result<ToolExecution> {
        let (path, out) = self.change(required(path)?, old, new)?;
        let diff = out.diff.expect("write/edit always produce a diff");
        Ok(ToolExecution {
            ok: true,
            summary: out.text.clone(),
            output: out.text,
            blob: out.blob,
            file_change: Some(FileChangeItem {
                path,
                added: diff.added,
                removed: diff.removed,
                source: FileChangeSource::StarVessel,
                diff_preview: Some(diff.unified),
                reverted: None,
            }),
            notice: out.notice,
            ..Default::default()
        })
    }

    // Return the path we actually verified and backed up, even through in-workspace links.
    fn change(&mut self, path: &str, old: Option<&str>, new: &str) -> Result<(String, ToolOutput)> {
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
        Ok((rel.to_owned(), output))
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
