//! Disk boundaries only. Session semantics and recovery of the causal tree belong to sv-core.
use crate::{check_id, hash, Result, RuntimeError};
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::Bytes, Searcher};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::{thread, time::Duration};
use sv_types::{ModelTarget, SearchHit, SessionSummary};

pub const BLOB_SPILL_THRESHOLD: usize = 32 * 1024;
const TAIL: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileFingerprint {
    pub size: u64,
    pub mtime_ns: u128,
}

impl FileFingerprint {
    pub(crate) fn from_meta(meta: &fs::Metadata) -> Result<Self> {
        Ok(Self {
            size: meta.len(),
            mtime_ns: meta
                .modified()?
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
        })
    }
}

pub fn atomic_write_with_retry_using(
    mut attempt: impl FnMut() -> io::Result<()>,
    mut sleep: impl FnMut(Duration),
) -> io::Result<()> {
    for ms in [10, 30, 80] {
        match attempt() {
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::PermissionDenied | io::ErrorKind::WouldBlock
                ) || cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33)) =>
            {
                sleep(Duration::from_millis(ms))
            }
            result => return result,
        }
    }
    attempt()
}

pub fn atomic_write_with_retry(path: &Path, bytes: &[u8]) -> Result<()> {
    write_checked(path, bytes, || Ok(true))
}

// Retry only after rechecking the workspace target. Syncing a large temp file can take time.
pub(crate) fn write_checked(
    path: &Path,
    bytes: &[u8],
    check: impl Fn() -> Result<bool>,
) -> Result<()> {
    let parent = path.parent().ok_or(RuntimeError::Invalid("缺少父目录"))?;
    let verify = || match check() {
        Ok(true) => Ok(()),
        Ok(false) => Err(io::Error::other(RuntimeError::OutsideWorkspace)),
        Err(e) => Err(io::Error::other(e)),
    };
    atomic_write_with_retry_using(
        || {
            verify()?;
            fs::create_dir_all(parent)?;
            let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
            verify()?;
            tmp.write_all(bytes)?;
            if let Ok(meta) = path.symlink_metadata() {
                if meta.is_file() {
                    tmp.as_file().set_permissions(meta.permissions())?;
                }
            }
            tmp.as_file().sync_data()?;
            verify()?;
            tmp.persist(path).map_err(|e| e.error)?;
            Ok(())
        },
        thread::sleep,
    )?;
    Ok(())
}

// The cache contains only facts from disk. Derive IDs and paths from the live directory.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Header {
    title: String,
    workspace: Option<String>,
    model: String,
    ts: u64,
}

type Index = HashMap<String, (FileFingerprint, Header)>;

pub struct SessionStore {
    pub(crate) home: PathBuf,
    index: Mutex<Option<Index>>,
}

impl SessionStore {
    pub fn new(home: impl Into<PathBuf>) -> Self {
        Self {
            home: home.into(),
            index: Mutex::default(),
        }
    }

    pub fn sessions_dir(&self) -> PathBuf {
        self.home.join("sessions")
    }

    fn model_path(&self, id: &str) -> Result<PathBuf> {
        check_id(id)?;
        let dir = self.sessions_dir();
        if dir.canonicalize()? != self.home.canonicalize()?.join("sessions") {
            return Err(RuntimeError::Invalid("会话目录已变化"));
        }
        let path = dir.join(format!("{id}.model.json"));
        match path.symlink_metadata() {
            Ok(m) if m.is_file() => Ok(path),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(path),
            _ => Err(RuntimeError::Invalid("会话模型文件无效")),
        }
    }

    pub fn session_model(&self, id: &str) -> Result<Option<ModelTarget>> {
        match fs::read(self.model_path(id)?) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn set_session_model(&self, id: &str, target: Option<&ModelTarget>) -> Result<()> {
        let path = self.model_path(id)?;
        let (_lock, session) = self.writer(id)?;
        if !session.symlink_metadata()?.is_file() {
            return Err(RuntimeError::Invalid("会话文件无效"));
        }
        if let Some(target) = target {
            atomic_write_with_retry(&path, &serde_json::to_vec(target)?)?;
        } else if path.try_exists()? {
            fs::remove_file(path)?;
        }
        Ok(())
    }

    pub fn delete_session(&self, id: &str) -> Result<()> {
        let dir = self.sessions_dir();
        if dir.canonicalize()? != self.home.canonicalize()?.join("sessions") {
            return Err(RuntimeError::Invalid("会话目录已变化"));
        }
        let (_lock, path) = self.writer(id)?;
        if !path.symlink_metadata()?.is_file() {
            return Err(RuntimeError::Invalid("会话文件无效"));
        }
        // Only remove the exact sidecars. Never derive deletion targets from JSONL contents.
        let mut sidecars = Vec::new();
        for (ext, directory) in [
            ("blobs", true),
            ("undo", true),
            ("jsonl.corrupt", false),
            ("model.json", false),
        ] {
            let target = path.with_extension(ext);
            match target.symlink_metadata() {
                Ok(m) if (directory && m.is_dir()) || (!directory && m.is_file()) => {
                    sidecars.push((target, directory));
                }
                Ok(_) => return Err(RuntimeError::Invalid("会话附属文件类型无效")),
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            }
        }
        // Invalidate the rebuildable index and keep the JSONL until cleanup succeeds,
        // so a failed deletion remains visible and can be retried.
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        let cache = self.home.join("cache");
        if cache.is_symlink() {
            return Err(RuntimeError::Invalid("缓存目录无效"));
        }
        match fs::remove_file(cache.join("index.json")) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.into()),
            _ => *index = None,
        }
        for (target, directory) in sidecars {
            if directory {
                fs::remove_dir_all(target)?;
            } else {
                fs::remove_file(target)?;
            }
        }
        Ok(fs::remove_file(path)?)
    }

    // A separate writer lock keeps the JSONL readable even on Windows.
    fn writer(&self, id: &str) -> Result<(File, PathBuf)> {
        check_id(id)?;
        let dir = self.sessions_dir();
        fs::create_dir_all(&dir)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join(".writer.lock"))?;
        lock.lock()?;
        Ok((lock, dir.join(format!("{id}.jsonl"))))
    }

    pub fn append_entry_line(&self, session_id: &str, json_line: &str) -> Result<()> {
        let line = json_line.trim_end_matches(['\n', '\r']);
        if line.is_empty() || line.contains(['\n', '\r']) {
            return Err(RuntimeError::Invalid("每次只能追加一条会话记录"));
        }
        let (_lock, path) = self.writer(session_id)?;
        let mut file = File::options()
            .create(true)
            .read(true)
            .append(true)
            .open(path)?;
        if file.metadata()?.len() > 0 {
            file.seek(SeekFrom::End(-1))?;
            let mut last = [0];
            file.read_exact(&mut last)?;
            if last[0] != b'\n' {
                file.write_all(b"\n")?;
            }
        }
        writeln!(file, "{line}")?;
        file.flush()?;
        Ok(())
    }

    pub fn heal_truncated_tail(&self, session_id: &str) -> Result<Option<PathBuf>> {
        let (_lock, path) = self.writer(session_id)?;
        let mut file = File::options().read(true).write(true).open(&path)?;
        let mut offset = file.metadata()?.len();
        let mut tail = Vec::new();
        // Scan backwards so a long, possibly non-UTF8 fragment is preserved in full.
        let mut nonempty = false;
        'scan: while offset > 0 {
            let n = offset.min(TAIL as u64) as usize;
            offset -= n as u64;
            file.seek(SeekFrom::Start(offset))?;
            let mut block = [0; TAIL];
            file.read_exact(&mut block[..n])?;
            for (i, &b) in block[..n].iter().enumerate().rev() {
                if b == b'\n' && nonempty {
                    offset += i as u64 + 1;
                    break 'scan;
                }
                nonempty |= !b.is_ascii_whitespace();
                tail.push(b);
            }
        }
        tail.reverse();
        if !nonempty || matches!(serde_json::from_slice::<Value>(&tail), Ok(Value::Object(_))) {
            return Ok(None);
        }
        let corrupt = path.with_extension("jsonl.corrupt");
        let mut backup = File::options().create(true).append(true).open(&corrupt)?;
        backup.write_all(&tail)?;
        backup.sync_data()?;
        file.set_len(offset)?;
        file.sync_data()?;
        Ok(Some(corrupt))
    }

    pub fn spill_blob_if_large(
        &self,
        session_id: &str,
        bytes: &[u8],
        ext: &str,
    ) -> Result<Option<String>> {
        check_id(session_id)?;
        check_id(ext)?;
        if bytes.len() <= BLOB_SPILL_THRESHOLD {
            return Ok(None);
        }
        let name = format!("{}.{ext}", &hash(bytes)[..16]);
        let dir = self.sessions_dir().join(format!("{session_id}.blobs"));
        atomic_write_with_retry(&dir.join(&name), bytes)?;
        Ok(Some(format!("blobs/{name}")))
    }

    fn files(&self) -> Result<Vec<fs::DirEntry>> {
        let dir = self.sessions_dir();
        fs::create_dir_all(&dir)?;
        let mut files = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            if name.to_str().is_some_and(|n| n.ends_with(".jsonl")) && entry.file_type()?.is_file()
            {
                files.push(entry);
            }
        }
        Ok(files)
    }

    pub fn load_or_refresh_index(&self) -> Result<Vec<SessionSummary>> {
        let path = self.home.join("cache/index.json");
        let mut guard = self.index.lock().unwrap_or_else(|e| e.into_inner());
        let old = guard
            .take()
            .or_else(|| serde_json::from_slice(&fs::read(&path).ok()?).ok());
        let files = self.files()?;
        let rows = parallel(&files, |chunk| {
            let mut rows = Vec::with_capacity(chunk.len());
            for file in chunk {
                let name = file.file_name().to_string_lossy().into_owned();
                let stamp = FileFingerprint::from_meta(&file.metadata()?)?;
                let header = match old.as_ref().and_then(|cache| cache.get(&name)) {
                    Some((prev, header)) if *prev == stamp => header.clone(),
                    _ => match summarize(&file.path())? {
                        Some(h) => h,
                        None => continue,
                    },
                };
                rows.push((name, (stamp, header)));
            }
            Ok(rows)
        })?;
        let next: Index = rows.into_iter().collect();
        if old.as_ref() != Some(&next) || !path.is_file() {
            atomic_write_with_retry(&path, &serde_json::to_vec(&next)?)?;
        }
        let sessions = self.sessions_dir();
        let mut summaries: Vec<_> = next
            .iter()
            .map(|(key, (_, head))| SessionSummary {
                id: key.trim_end_matches(".jsonl").into(),
                jsonl_path: sessions.join(key).to_string_lossy().into_owned(),
                title: head.title.clone(),
                workspace: head.workspace.clone(),
                provider: None,
                model: head.model.clone(),
                updated_at: head.ts,
                trust_mode: Default::default(),
                active: None,
                needs_attention: None,
                branch_count: None,
            })
            .collect();
        summaries.sort_unstable_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
        *guard = Some(next);
        Ok(summaries)
    }

    pub fn search_sessions(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        if query.is_empty() || limit == 0 {
            return Ok(vec![]);
        }
        let quoted = serde_json::to_string(query)?;
        let matcher = RegexMatcherBuilder::new()
            .fixed_strings(true)
            .build_many(&[&quoted[1..quoted.len() - 1], r"\u"])?;
        let mut files = self.files()?;
        files.sort_by_cached_key(fs::DirEntry::file_name);
        let mut hits = parallel(&files, |chunk| {
            let mut searcher = Searcher::new();
            let mut hits = Vec::new();
            let mut matches = Vec::new();
            for file in chunk {
                let path = file.path();
                // Reserve one slot per matching receipt until its formal entry arrives, even at the limit.
                let mut receipts = HashMap::new();
                let sink = Bytes(|_, line: &[u8]| {
                    let Ok(v) = serde_json::from_slice::<Value>(line) else {
                        return Ok(true);
                    };
                    let Some(hit) = visible_match(&v, query) else {
                        return Ok(true);
                    };
                    let consumed = matches!(v["type"].as_str(), Some("steer" | "follow_up"));
                    if let Some(index) = v["input_id"]
                        .as_str()
                        .filter(|_| consumed)
                        .and_then(|id| receipts.remove(id))
                    {
                        matches[index] = hit;
                    } else if hits.len() + matches.len() < limit {
                        if v["type"] == "meta" && v["queued_kind"].is_string() {
                            receipts.insert(hit.0.clone(), matches.len());
                        }
                        matches.push(hit);
                    }
                    Ok(!receipts.is_empty() || hits.len() + matches.len() < limit)
                });
                searcher.search_path(&matcher, &path, sink)?;
                if matches.is_empty() {
                    continue;
                }
                let Some(s) = summarize(&path)? else {
                    matches.clear();
                    continue;
                };
                let id = path.file_stem().unwrap_or_default().to_string_lossy();
                hits.extend(matches.drain(..).map(|(entry_id, snippet)| SearchHit {
                    session_id: id.to_string(),
                    session_title: s.title.clone(),
                    entry_id,
                    snippet,
                }));
                if hits.len() == limit {
                    break;
                }
            }
            Ok(hits)
        })?;
        hits.truncate(limit);
        Ok(hits)
    }
}

// Keep the input order, independent of worker completion order.
fn parallel<T: Send>(
    files: &[fs::DirEntry],
    scan: impl Fn(&[fs::DirEntry]) -> Result<Vec<T>> + Sync,
) -> Result<Vec<T>> {
    let workers = thread::available_parallelism().map_or(1, usize::from);
    if files.len() < 64 || workers == 1 {
        return scan(files);
    }
    thread::scope(|scope| {
        let tasks: Vec<_> = files
            .chunks(files.len().div_ceil(workers))
            .map(|chunk| scope.spawn(|| scan(chunk)))
            .collect();
        let mut out = Vec::new();
        for task in tasks {
            out.extend(
                task.join()
                    .map_err(|_| RuntimeError::Invalid("会话扫描中断"))??,
            );
        }
        Ok(out)
    })
}

fn visible_match(v: &Value, query: &str) -> Option<(String, String)> {
    let fields = ["title", "text", "summary", "output"].map(|key| &v[key]);
    let snippet = fields
        .into_iter()
        .chain([&v["thought"]["summary"]])
        .chain(v["items"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .find_map(|text| {
            let i = text.find(query)?;
            let start = text.ceil_char_boundary(i.saturating_sub(60));
            let end = text.floor_char_boundary((i + query.len() + 100).min(text.len()));
            Some(text[start..end].to_owned())
        })?;
    Some((v["id"].as_str().unwrap_or_default().into(), snippet))
}

fn summarize(path: &Path) -> Result<Option<Header>> {
    let mut reader = BufReader::new(File::open(path)?);
    let mut line = Vec::new();
    reader.read_until(b'\n', &mut line)?;
    let Ok(mut summary) = serde_json::from_slice::<Header>(&line) else {
        return Ok(None);
    };
    let size = reader.get_ref().metadata()?.len();
    let offset = size.saturating_sub(TAIL as u64);
    if offset > line.len() as u64 {
        reader.seek(SeekFrom::Start(offset))?;
    }
    let mut tail = Vec::new();
    reader.take(TAIL as u64).read_to_end(&mut tail)?;
    for bytes in tail.split(|b| *b == b'\n').filter(|s| !s.is_empty()) {
        // A partial first line and a torn final line are both disposable here.
        if let Ok(v) = serde_json::from_slice::<Value>(bytes) {
            if let Some(title) = v["title"].as_str() {
                summary.title = title.into();
            }
            if let Some(model) = v["model"].as_str() {
                summary.model = model.into();
            }
            if let Some(ts) = v["ts"].as_u64() {
                summary.ts = ts;
            }
        }
    }
    Ok(Some(summary))
}
