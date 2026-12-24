use super::path_facts::*;
use super::storage::*;
use super::tools::*;
use super::undo::*;
use crate::Result;
use std::{fs, io, io::Write, path::Path, time::Instant};
use tempfile::tempdir;

#[test]
fn canonical_paths_and_config() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let home = root.join("user/.starvessel");
    let facts = |s| resolve_path_facts(s, Some(root), &home);
    let f = facts("a/../src/中文.rs")?;
    assert!(f.inside_workspace && !f.exists && !f.is_symlink && !f.is_config_path);
    assert_eq!(f.relative_to_workspace.as_deref(), Some("src/中文.rs"));
    assert!(facts("src/../../outside").is_err());
    assert!(facts(".starvessel/rules/new.toml")?.is_config_path);
    assert!(facts("user/.starvessel/config.toml")?.is_config_path);
    let f = resolve_path_facts(utf8(&home)?, None, &home)?;
    assert!(f.is_config_path && !f.inside_workspace && f.relative_to_workspace.is_none());
    Ok(())
}

#[test]
fn missing_home_respects_platform_case_sensitivity() -> Result<()> {
    let tmp = tempdir()?;
    let insensitive = cfg!(any(target_os = "macos", windows));
    for (home, requested, expected) in [
        (".starvessel", ".STARVESSEL/config.toml", insensitive),
        (
            "Büro/.starvessel",
            "BÜRO/.StarVessel/config.toml",
            insensitive,
        ),
        (".starvessel", ".STARVESSEL-old/config.toml", false),
    ] {
        let home = tmp.path().join(home);
        let path = tmp.path().join(requested);
        let facts = resolve_path_facts(utf8(&path)?, None, &home)?;
        assert!(!facts.exists);
        assert_eq!(facts.is_config_path, expected, "{requested}");
    }
    Ok(())
}

#[test]
fn links_and_open_time_swaps() -> Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::{symlink as link_file, symlink as link_dir};
    #[cfg(windows)]
    use std::os::windows::fs::{symlink_dir as link_dir, symlink_file as link_file};
    let tmp = tempdir()?;
    let root = tmp.path().join("work");
    let home = tmp.path().join(".starvessel");
    fs::create_dir_all(root.join(".starvessel"))?;
    fs::create_dir(&home)?;
    let secret = home.join("key");
    fs::write(&secret, "secret")?;
    let store = SessionStore::new(&home);
    let mut tools = WorkspaceTools::new(&root, &store, "s", "t")?;
    let facts = |s| resolve_path_facts(s, Some(&root), &home);
    assert!(facts("file")?.inside_workspace);
    link_file(&secret, root.join("file"))?;
    assert!(open_file(&root.join("file")).is_err());
    link_dir(&home, root.join("dir"))?;
    link_dir(root.join(".starvessel"), root.join("cfg"))?;
    assert!(facts("cfg/new")?.is_config_path);
    assert!(tools.write("cfg/new", "x").is_err());
    let approved = facts("cfg/new")?;
    let mut tools = tools.with_confirmation(&approved);
    tools.write("cfg/new", "confirmed")?;
    assert!(tools.write("cfg/new", "again").is_err());
    for path in ["file", "dir/key", "dir/missing/new"] {
        let f = facts(path)?;
        assert!(f.is_symlink && !f.inside_workspace && f.is_config_path);
        assert!(Path::new(&f.canonical).starts_with(home.canonicalize()?));
        assert!(tools.read(path).is_err());
        assert!(tools.edit(path, "secret", "oops").is_err());
        assert!(tools.write(path, "oops").is_err());
    }
    assert!(tools.grep("dir", "secret").is_err());
    assert!(tools.find("dir", "*").is_err());
    assert_eq!(fs::read_to_string(secret)?, "secret");
    assert!(!home.join("missing").exists());
    Ok(())
}

#[test]
fn tools_undo_and_conflict() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let store = SessionStore::new(root.join(".starvessel"));
    let mut tools = WorkspaceTools::new(root, &store, "s", "t")?;
    let undo = UndoManager::new(store.sessions_dir());
    fs::write(root.join("old"), "原文")?;
    tools.write("old", "草稿")?;
    let change = tools.edit("old", "草稿", "部署")?.diff.unwrap();
    assert_eq!((change.added, change.removed), (1, 1));
    assert_eq!(tools.read("old")?.text, "部署");
    tools.write("src/new.rs", "鉴权\n")?;
    assert_eq!(tools.grep(".", "鉴权")?.text, "src/new.rs:1:鉴权\n");
    assert_eq!(tools.find(".", "*.rs")?.text, "src/new.rs\n");
    let file = fs::File::options().write(true).open(root.join("old"))?;
    let mtime = file.metadata()?.modified()?;
    fs::write(root.join("old"), "他改")?;
    file.set_modified(mtime)?;
    drop(file);
    let first = undo.restore_turn("s", "t", root, false)?;
    assert_eq!(first.conflicts, ["old"]);
    assert_eq!(first.report.restored_files, ["src/new.rs"]);
    assert!(!root.join("src/new.rs").exists());
    assert_eq!(tools.read("old")?.text, "他改");
    fs::write(root.join("src/new.rs"), "外部新建")?;
    undo.restore_turn("s", "t", root, true)?;
    assert_eq!(tools.read("src/new.rs")?.text, "外部新建");
    assert_eq!(tools.read("old")?.text, "原文");
    Ok(())
}

#[test]
fn incomplete_backup_conflict_and_large_skip() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let undo = UndoManager::new(root.join("sessions"));
    let file = root.join("external");
    fs::write(&file, "before")?;
    undo.backup_before_edit("s", "t", root, "external")?;
    fs::write(&file, "after")?;
    let unknown = undo.restore_turn("s", "t", root, false)?;
    assert_eq!(unknown.conflicts, ["external"]);
    assert_eq!(fs::read_to_string(&file)?, "after");
    undo.record_after_edit("s", "t", root, "external", b"after")?;
    fs::File::create(root.join("large"))?.set_len(MAX_UNDO_FILE_BYTES + 1)?;
    let b = undo.backup_before_edit("s", "t", root, "large")?;
    assert!(b.entry.skipped_large_file && b.entry.backup_file.is_none() && b.notice.is_some());
    let report = undo.restore_turn("s", "t", root, false)?;
    assert_eq!(report.skipped_large_files, ["large"]);
    assert_eq!(fs::read_to_string(file)?, "before");
    Ok(())
}

#[test]
fn scan_detects_added_modified_deleted() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    fs::write(root.join(".gitignore"), "*.log\n")?;
    fs::write(root.join("removed"), "")?;
    fs::write(root.join("ours"), "x")?;
    let before = scan_workspace(root)?;
    fs::remove_file(root.join("removed"))?;
    for name in [
        "ours",
        "external",
        "skip.log",
        "node_modules/x",
        "target/x",
        ".starvessel/x",
        ".git/x",
    ] {
        atomic_write_with_retry(&root.join(name), b"changed")?;
    }
    let scan = classify_workspace_changes(&before, &scan_workspace(root)?, &["ours".into()]);
    assert_eq!(scan.starvessel_files, ["ours"]);
    assert_eq!(scan.external_files, ["external", "removed"]);
    Ok(())
}

#[test]
fn retry_schedule() -> Result<()> {
    let mut delays = vec![];
    let mut attempt = 0;
    atomic_write_with_retry_using(
        || {
            attempt += 1;
            if attempt < 4 {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(())
        },
        |delay| delays.push(delay.as_millis()),
    )?;
    assert_eq!(delays, [10, 30, 80]);
    assert!(atomic_write_with_retry_using(
        || Err(io::ErrorKind::InvalidInput.into()),
        |_| panic!()
    )
    .is_err());
    Ok(())
}

#[test]
fn heal_bare_json_scalar_tail() -> Result<()> {
    let tmp = tempdir()?;
    let store = SessionStore::new(tmp.path());
    let dir = store.sessions_dir();
    fs::create_dir(&dir)?;
    let file = dir.join("s.jsonl");
    fs::write(&file, b"{\"v\":1}\n123")?;
    let backup = store.heal_truncated_tail("s")?.unwrap();
    assert_eq!(backup, dir.join("s.jsonl.corrupt"));
    assert_eq!(fs::read(backup)?, b"123");
    assert_eq!(fs::read(file)?, b"{\"v\":1}\n");
    assert!(store.heal_truncated_tail("s")?.is_none());
    Ok(())
}

#[test]
fn heal_and_spill_bytes() -> Result<()> {
    let tmp = tempdir()?;
    let store = SessionStore::new(tmp.path());
    store.append_entry_line("s", r#"{"v":1}"#)?;
    store.append_entry_line("s", "{}")?;
    let file = store.sessions_dir().join("s.jsonl");
    let valid = fs::read(&file)?;
    assert_eq!(valid, b"{\"v\":1}\n{}\n");
    let mut raw = vec![b'x'; 9300];
    raw.extend_from_slice(b"\xff\n \n");
    fs::write(&file, [&valid[..], &raw].concat())?;
    assert_eq!(fs::read(store.heal_truncated_tail("s")?.unwrap())?, raw);
    assert_eq!(fs::read(&file)?, valid);
    assert!(store.heal_truncated_tail("s")?.is_none());
    let big = "中".repeat(12000);
    fs::write(tmp.path().join("large"), &big)?;
    let output = WorkspaceTools::new(tmp.path(), &store, "s", "t")?.read("large")?;
    assert!(output.text.len() <= BLOB_SPILL_THRESHOLD);
    let blob = output.blob.unwrap();
    assert_eq!(
        fs::read_to_string(store.sessions_dir().join(format!("s.{blob}")))?,
        big
    );
    assert!(store
        .spill_blob_if_large("s", &big.as_bytes()[..BLOB_SPILL_THRESHOLD], "txt")?
        .is_none());
    assert!(store.append_entry_line("../escape", "{}").is_err());
    Ok(())
}

#[test]
fn m0_4_index_and_cjk_search() -> Result<()> {
    let tmp = tempdir()?;
    let store = SessionStore::new(tmp.path());
    let dir = store.sessions_dir();
    fs::create_dir(&dir)?;
    let head = r#"{"v":1,"id":"e_01020304","type":"session_meta","title":"测试","model":"m","parent":null,"ts":1}"#;
    let hidden = r#"{"id":"e_11111111","type":"assistant","tool_calls":[{"args":{"text":"鉴权"}}],"context":{"cached_tokens":1},"thought":{"opaque":{"payload":"部署"}}}"#;
    let pad = "a".repeat(100_000);
    let body = format!("{head}\n{{\"text\":\"{pad}\"}}\n{hidden}\n");
    for n in 0..2000 {
        fs::write(dir.join(format!("{n:08x}.jsonl")), &body)?;
    }
    let start = Instant::now();
    assert_eq!(store.load_or_refresh_index()?.len(), 2000);
    let cold = start.elapsed();
    assert!(tmp.path().join("cache/index.json").is_file());
    // Change titles but keep size and mtime. The new title shows up only if an unchanged session is read again.
    for n in (2..2000).step_by(100) {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .open(dir.join(format!("{n:08x}.jsonl")))?;
        let mtime = file.metadata()?.modified()?;
        file.write_all(body.replace("测试", "重读").as_bytes())?;
        file.set_modified(mtime)?;
    }
    let start = Instant::now();
    let index = store.load_or_refresh_index()?;
    let warm = start.elapsed();
    assert!(index.len() == 2000 && index.iter().all(|s| s.title == "测试"));
    store.append_entry_line(
        "00000001",
        r#"{"id":"a","ts":3,"title":"新版","model":"m2","items":["鉴权"]}"#,
    )?;
    store.append_entry_line("000007cf", r#"{"id":"b","ts":2,"text":"部署"}"#)?;
    // This refresh also syncs the index to disk, which takes as long as other writers keep the disk busy.
    // So check what it read, and time only the warm refresh, which writes nothing.
    let index = store.load_or_refresh_index()?;
    eprintln!("2,000 sessions (~200 MB) cold {cold:?}, warm {warm:?}");
    assert!(warm.as_millis() < 50);
    assert!(index.len() == 2000 && index[1..].iter().all(|s| s.title == "测试"));
    assert_eq!(
        (&*index[0].title, &*index[0].model, index[0].updated_at),
        ("新版", "m2", 3)
    );
    let start = Instant::now();
    let reopened = SessionStore::new(tmp.path()).load_or_refresh_index()?;
    eprintln!("2,000 sessions from disk cache {:?}", start.elapsed());
    assert_eq!(reopened, index);
    for (query, id) in [
        ("鉴权", "a"),
        ("部", "b"),
        ("部署", "b"),
        ("tool_calls", ""),
        ("parent", ""),
        ("session_meta", ""),
        ("cached_tokens", ""),
        ("type", ""),
        ("id", ""),
        ("ts", ""),
    ] {
        let start = Instant::now();
        let hits = store.search_sessions(query, 20)?;
        eprintln!("{query} {:?}, {} hits", start.elapsed(), hits.len());
        if id.is_empty() {
            assert!(hits.is_empty());
        } else {
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].entry_id, id);
            let sid = if id == "a" { "00000001" } else { "000007cf" };
            assert_eq!(hits[0].session_id, sid);
            assert!(hits[0].snippet.contains(query));
        }
    }
    Ok(())
}
