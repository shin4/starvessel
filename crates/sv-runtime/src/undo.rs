use crate::path_facts::{checked_path, open_file, relative};
pub use crate::storage::FileFingerprint;
use crate::storage::{atomic_write_with_retry, write_checked};
use crate::{check_id, hash, Result, RuntimeError};
use ignore::{Walk, WalkBuilder};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use sv_types::UndoReport;

pub const MAX_UNDO_FILE_BYTES: u64 = 20 * 1024 * 1024;
pub const LARGE_FILE_NOTICE: &str = "大文件不自动备份，修改后无法一键撤回";

pub type WorkspaceSnapshot = BTreeMap<String, FileFingerprint>;

pub(crate) fn walk(root: &Path) -> Walk {
    WalkBuilder::new(root)
        .hidden(false)
        .parents(false)
        .git_global(false)
        .require_git(false)
        .filter_entry(|e| {
            !matches!(
                e.file_name().to_str(),
                Some(".git" | "node_modules" | "target" | ".starvessel")
            )
        })
        .build()
}

pub fn scan_workspace(workspace_root: &Path) -> Result<WorkspaceSnapshot> {
    let mut snapshot = BTreeMap::new();
    for file in walk(workspace_root) {
        let file = file?;
        if file.file_type().is_some_and(|t| t.is_file()) {
            let path = relative(file.path(), workspace_root)?;
            snapshot.insert(path, FileFingerprint::from_meta(&file.metadata()?)?);
        }
    }
    Ok(snapshot)
}

#[derive(Debug, Default)]
pub struct ExternalChangeScan {
    pub starvessel_files: Vec<String>,
    pub external_files: Vec<String>,
}

/// Supply only paths with a restorable backup (including previously absent files).
pub fn classify_workspace_changes(
    before: &WorkspaceSnapshot,
    after: &WorkspaceSnapshot,
    starvessel_edited_rel_paths: &[String],
) -> ExternalChangeScan {
    let paths: BTreeSet<_> = before.keys().chain(after.keys()).collect();
    let (starvessel_files, external_files) = paths
        .into_iter()
        .filter(|p| before.get(*p) != after.get(*p))
        .cloned()
        .partition(|p| starvessel_edited_rel_paths.contains(p));
    ExternalChangeScan {
        starvessel_files,
        external_files,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
enum PostEdit {
    Restored,
    Missing,
    Present(FileFingerprint, String),
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UndoEntry {
    pub path: String,
    pub existed_before: bool,
    pub mtime_ns: Option<u128>,
    pub size: Option<u64>,
    pub content_hash: Option<String>,
    pub skipped_large_file: bool,
    pub backup_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    post_edit: Option<PostEdit>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UndoTurnManifest {
    pub turn_id: String,
    pub entries: Vec<UndoEntry>,
}

#[derive(Debug)]
pub struct UndoBackupOutcome {
    pub entry: UndoEntry,
    pub notice: Option<&'static str>,
}

#[derive(Debug)]
pub struct UndoRestoreResult {
    pub restored_files: Vec<String>,
    pub conflicts: Vec<String>,
    pub skipped_large_files: Vec<String>,
    pub report: UndoReport,
}

pub struct UndoManager {
    sessions_dir: PathBuf,
}

fn state(path: &Path) -> Result<PostEdit> {
    let mut file = match open_file(path) {
        Err(RuntimeError::Io(e)) if e.kind() == ErrorKind::NotFound => {
            return Ok(PostEdit::Missing)
        }
        result => result?,
    };
    let stamp = FileFingerprint::from_meta(&file.metadata()?)?;
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    Ok(PostEdit::Present(stamp, hex::encode(digest.finalize())))
}

impl UndoManager {
    pub fn new(sessions_dir: impl Into<PathBuf>) -> Self {
        Self {
            sessions_dir: sessions_dir.into(),
        }
    }

    fn target(&self, root: &Path, rel: &str) -> Result<PathBuf> {
        let home = self.sessions_dir.parent().unwrap_or(&self.sessions_dir);
        checked_path(rel, root, home)
    }

    fn manifest(&self, session: &str, turn: &str) -> Result<(PathBuf, UndoTurnManifest)> {
        check_id(session)?;
        check_id(turn)?;
        let dir = self.sessions_dir.join(format!("{session}.undo")).join(turn);
        let manifest = match fs::read(dir.join("manifest.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == ErrorKind::NotFound => UndoTurnManifest {
                turn_id: turn.into(),
                entries: vec![],
            },
            Err(e) => return Err(e.into()),
        };
        Ok((dir, manifest))
    }

    /// Per-turn mutations are serialized by the caller. Always retain the first preimage.
    pub fn backup_before_edit(
        &self,
        session: &str,
        turn: &str,
        root: &Path,
        rel: &str,
    ) -> Result<UndoBackupOutcome> {
        let (dir, mut manifest) = self.manifest(session, turn)?;
        let path = self.target(root, rel)?;
        let entry = if let Some(original) = manifest.entries.iter().find(|e| e.path == rel) {
            if let Some(expected) = &original.post_edit {
                if &state(&path)? != expected {
                    return Err(RuntimeError::Invalid("文件已被外部修改，请重新读取"));
                }
            }
            original.clone()
        } else {
            let mut entry = UndoEntry {
                path: rel.into(),
                existed_before: path.try_exists()?,
                ..Default::default()
            };
            if entry.existed_before {
                let file = open_file(&path)?;
                let stamp = FileFingerprint::from_meta(&file.metadata()?)?;
                entry.mtime_ns = Some(stamp.mtime_ns);
                entry.size = Some(stamp.size);
                entry.skipped_large_file = stamp.size > MAX_UNDO_FILE_BYTES;
                if !entry.skipped_large_file {
                    let mut bytes = Vec::new();
                    file.take(MAX_UNDO_FILE_BYTES + 1).read_to_end(&mut bytes)?;
                    if bytes.len() as u64 != stamp.size {
                        return Err(RuntimeError::Invalid("备份时文件已变化"));
                    }
                    let name = hash(&bytes);
                    atomic_write_with_retry(&dir.join(&name), &bytes)?;
                    entry.backup_file = Some(name.clone());
                    entry.content_hash = Some(name);
                }
            }
            manifest.entries.push(entry.clone());
            atomic_write_with_retry(&dir.join("manifest.json"), &serde_json::to_vec(&manifest)?)?;
            entry
        };
        Ok(UndoBackupOutcome {
            notice: entry.skipped_large_file.then_some(LARGE_FILE_NOTICE),
            entry,
        })
    }

    /// Record a confirmed peer result, or bind a built-in write to its exact output bytes.
    pub fn record_after_edit(
        &self,
        session: &str,
        turn: &str,
        root: &Path,
        rel: &str,
        written: Option<&[u8]>,
    ) -> Result<()> {
        let (dir, mut manifest) = self.manifest(session, turn)?;
        let entry = manifest
            .entries
            .iter_mut()
            .find(|e| e.path == rel)
            .ok_or(RuntimeError::Invalid("缺少写前备份"))?;
        let path = self.target(root, rel)?;
        entry.post_edit = Some(match written {
            Some(bytes) => {
                PostEdit::Present(FileFingerprint::from_meta(&path.metadata()?)?, hash(bytes))
            }
            None => state(&path)?,
        });
        atomic_write_with_retry(&dir.join("manifest.json"), &serde_json::to_vec(&manifest)?)
    }

    pub fn restore_turn(
        &self,
        session: &str,
        turn: &str,
        root: &Path,
        force_overwrite_conflicts: bool,
    ) -> Result<UndoRestoreResult> {
        let (dir, mut manifest) = self.manifest(session, turn)?;
        let (mut restored_files, mut conflicts, mut skipped_large_files) = (vec![], vec![], vec![]);
        for entry in &mut manifest.entries {
            let rel = &entry.path;
            if entry.post_edit == Some(PostEdit::Restored) {
                continue;
            }
            if entry.skipped_large_file {
                skipped_large_files.push(rel.clone());
                continue;
            }
            let path = self.target(root, rel)?;
            // Unknown postimages (crash or unconfirmed peer) require explicit overwrite.
            if !force_overwrite_conflicts && entry.post_edit != Some(state(&path)?) {
                conflicts.push(rel.clone());
                continue;
            }
            if entry.existed_before {
                let name = entry
                    .backup_file
                    .as_deref()
                    .ok_or(RuntimeError::Invalid("缺少备份文件"))?;
                check_id(name)?;
                let bytes = fs::read(dir.join(name))?;
                if Some(hash(&bytes)) != entry.content_hash {
                    return Err(RuntimeError::Invalid("备份校验失败"));
                }
                write_checked(&path, &bytes, || Ok(self.target(root, rel)? == path))?;
            } else if path.try_exists()? {
                fs::remove_file(self.target(root, rel)?)?;
            }
            entry.post_edit = Some(PostEdit::Restored);
            restored_files.push(rel.clone());
        }
        // Retrying only the conflicts must never reapply successful restorations.
        if !restored_files.is_empty() {
            atomic_write_with_retry(&dir.join("manifest.json"), &serde_json::to_vec(&manifest)?)?;
        }
        let report = UndoReport {
            restored_files: restored_files.clone(),
            skipped_external: conflicts.clone(),
        };
        Ok(UndoRestoreResult {
            restored_files,
            conflicts,
            skipped_large_files,
            report,
        })
    }
}
