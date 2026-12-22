use std::io::{self, BufReader, Read};
use sv_core::tree::*;
use sv_types::SessionEntryType::ToolResult;

const ROOT: &str = r#"{"v":1,"id":"e_7f3a9c12","parent":null,"ts":1,"type":"session_meta","title":"重构🔑","workspace":"/work"}"#;
const USER: &str =
    r#"{"id":"e_91c20e44","parent":"e_7f3a9c12","ts":2,"type":"user","text":"排查鉴权"}"#;
const ASSISTANT: &str = r#"{"id":"e_a305f819","parent":"e_91c20e44","ts":3,"type":"assistant","thought":{"summary":"核对","opaque":{"wire":"openai_chat:deepseek","kind":"reasoning_content","payload":"...=="}},"tool_calls":[{"id":"tc_1","name":"read","args":{"path":"src/auth.rs"}},{"id":"tc_2","name":"edit","args":{}}],"context":{"buckets":[420,48,380,95],"cached_tokens":420},"usage":{"in":943,"out":86}}"#;
const FIRST: &str = r#"{"id":"e_c7192b01","parent":"e_a305f819","ts":4,"type":"tool_result","call_id":"tc_1","ok":true}"#;
const SECOND: &str = r#"{"id":"e_00000000","parent":"e_c7192b01","ts":5,"type":"tool_result","call_id":"tc_2","ok":false}"#;
const STEER: &str =
    r#"{"id":"e_d04e662a","parent":"e_c7192b01","ts":6,"type":"steer","text":"顺便检查"}"#;

#[test]
fn m0_4_entry_ids_and_cross_platform_paths() {
    for (n, expected) in [
        (0, "e_00000000"),
        (0xab, "e_000000ab"),
        (u32::MAX, "e_ffffffff"),
    ] {
        assert_eq!(format_entry_id(n), expected);
        assert!(is_valid_entry_id(expected));
    }
    for id in [
        "",
        "7f3a9c12",
        "e_abcd",
        "e_123456789",
        "e_00000g00",
        "e_AAAAAAAA",
        "e_中文00",
        "你1234567",
    ] {
        assert!(!is_valid_entry_id(id));
    }
    assert_eq!(
        normalize_workspace_rel_path(r".\文档//./方案..md").unwrap(),
        "文档/方案..md"
    );
    assert_eq!(normalize_workspace_rel_path(".").unwrap(), ".");
    for path in [
        "",
        "/unix",
        r"C:\windows",
        "x:/drive",
        "x:file",
        r"\root",
        r"\\server\share",
        "../a",
        "a/b/..",
        r"a\..\file",
        "a/.. /file",
        "./C:/file",
        "a\0b",
    ] {
        assert!(normalize_workspace_rel_path(path).is_err(), "{path:?}");
    }
}

#[test]
fn m0_4_v1_schema_and_fatal_versions() {
    let future = "{\"type\":\"session_meta\",\"v\":2,\"new_field\":[]}\n{";
    let unsupported = parse_jsonl(future);
    assert_eq!(
        unsupported.fatal_error,
        Some(SessionError::UnsupportedVersion(2))
    );
    assert!(unsupported.corrupt_tail.is_none());
    assert_eq!(unsupported.clean_truncate_offset, future.len());
    let report = parse_jsonl(&[ROOT, USER, ASSISTANT].join("\n"));
    assert!(report.fatal_error.is_none() && report.skipped_lines.is_empty());
    assert_eq!(report.tree.root_id(), Some("e_7f3a9c12"));
    let entry = report.tree.get("e_a305f819").unwrap();
    assert_eq!(entry.context.as_ref().unwrap().cached_tokens, 420);
    assert_eq!(entry.usage.as_ref().unwrap().input, 943);
    assert_eq!(
        entry
            .thought
            .as_ref()
            .unwrap()
            .opaque
            .as_ref()
            .unwrap()
            .payload,
        "...=="
    );
    for (header, expected) in [
        (ROOT.replace("\"v\":1,", ""), SessionError::MissingVersion),
        (
            ROOT.replace("\"v\":1", "\"v\":2"),
            SessionError::UnsupportedVersion(2),
        ),
        (
            ROOT.replace("\"v\":1", "\"v\":0"),
            SessionError::UnsupportedVersion(0),
        ),
        (USER.into(), SessionError::MissingRoot),
    ] {
        let report = parse_jsonl(&format!("{header}\n{USER}"));
        assert_eq!(report.fatal_error, Some(expected));
        assert_eq!(report.tree.root_id(), None);
        assert!(report.corrupt_tail.is_none());
    }
}

#[test]
fn m0_4_corrupt_tail_is_lossless_at_byte_boundaries() {
    let prefix = format!("{ROOT}\r\n\n{USER}\r\n \t\n");
    for suffix in [
        b"{\"ts\":".as_slice(),
        b"{\"text\":\"\xe9\x80",
        b"  nope\r\n  \n\n",
        b"[]oops\n",
    ] {
        let bytes = [prefix.as_bytes(), suffix].concat();
        let report = parse_jsonl_reader(BufReader::with_capacity(2, bytes.as_slice())).unwrap();
        let tail = report.corrupt_tail.unwrap();
        assert_eq!(tail.line_number, 5);
        assert_eq!(tail.byte_offset, prefix.len());
        assert_eq!(report.clean_truncate_offset, prefix.len());
        assert_eq!(tail.raw_line, suffix);
        assert_eq!(
            [&bytes[..report.clean_truncate_offset], &tail.raw_line].concat(),
            bytes
        );
        assert!(report.skipped_lines.is_empty());
        assert_eq!(report.tree.leaf_ids(), ["e_91c20e44"]);
    }
    for end in ["", "\n", "\r\n\n  "] {
        let input = format!("{ROOT}\r\n{USER}{end}");
        let report = parse_jsonl(&input);
        assert_eq!(report.clean_truncate_offset, input.len());
        assert!(report.corrupt_tail.is_none());
    }
}

#[test]
fn m0_4_io_error_is_not_a_power_loss_tail() {
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::other("read failure"))
        }
    }
    let reader = BufReader::new(b"{".as_slice().chain(Broken));
    assert_eq!(
        parse_jsonl_reader(reader).unwrap_err().kind(),
        io::ErrorKind::Other
    );
}

#[test]
fn m0_4_skips_middle_corruption_reparents_orphans_and_excludes_meta() {
    let meta = r#"{"id":"e_12345678","type":"meta","ts":3,"summary":"context_summary"}"#;
    let from_meta = FIRST.replace("e_a305f819", "e_12345678");
    let input = [
        ROOT, "{", "   ", "bad", ASSISTANT, meta, &from_meta, FIRST, "{}", "{",
    ]
    .join("\n");
    let report = parse_jsonl(&input);
    assert_eq!(
        report
            .skipped_lines
            .iter()
            .map(|s| s.line_number)
            .collect::<Vec<_>>(),
        [2, 4, 8, 9]
    );
    assert!(report.skipped_lines.iter().all(|s| !s.error.is_empty()));
    assert_eq!(report.corrupt_tail.unwrap().line_number, 10);
    assert_eq!(report.meta_entries[0].id, "e_12345678");
    let tree = report.tree;
    assert!(tree.fork_from("e_12345678").is_err());
    assert!(tree.get("e_12345678").is_none());
    assert!(tree.lineage_to("e_12345678").is_err());
    assert_eq!(report.reparented.len(), 2);
    for (i, (id, old, new)) in [
        ("e_a305f819", "e_91c20e44", "e_7f3a9c12"),
        ("e_c7192b01", "e_12345678", "e_a305f819"),
    ]
    .into_iter()
    .enumerate()
    {
        let entry = tree.get(id).unwrap();
        assert_eq!(entry.reparented_from.as_deref(), Some(old));
        assert_eq!(entry.parent.as_deref(), Some(new));
        let repair = &report.reparented[i];
        assert_eq!(repair.entry_id, id);
        assert_eq!(repair.original_parent, old);
        assert_eq!(repair.new_parent, new);
    }
    assert_eq!(tree.lineage_to("e_c7192b01").unwrap().len(), 3);
}

#[test]
fn m0_4_fork_and_repairs_are_branch_local() {
    let input = [ROOT, USER, ASSISTANT, FIRST, SECOND, STEER].join("\n");
    let tree = parse_jsonl(&input).tree;
    assert_eq!(tree.children("e_c7192b01"), ["e_00000000", "e_d04e662a"]);
    assert_eq!(tree.leaf_ids(), ["e_00000000", "e_d04e662a"]);
    assert_eq!(
        tree.fork_from("e_a305f819").unwrap().parent_id,
        "e_a305f819"
    );
    assert!(tree.fork_from("e_deadbeef").is_err());
    let complete = tree.project_lineage("e_00000000").unwrap();
    assert!(complete.repairs.is_empty());
    let fork = tree.project_lineage("e_d04e662a").unwrap();
    assert_eq!(fork.repairs.len(), 1);
    let repair = &fork.repairs[0];
    assert_eq!(repair.call_id, "tc_2");
    assert_eq!(repair.assistant_id, "e_a305f819");
    let result = &fork.entries[4];
    assert_eq!(result.entry_type, ToolResult);
    assert_eq!(repair.result_id, result.id);
    assert_eq!(result.synthetic, Some(true));
    use sv_core::context::{cut_index, select_compaction_slice};
    let plan = select_compaction_slice(&fork.entries, 1).unwrap();
    assert_eq!(plan.compacted_up_to_id, "e_c7192b01");
    assert_eq!(cut_index(&fork.entries, &plan.compacted_up_to_id), Some(5));
    assert_eq!(cut_index(&fork.entries, &result.id), None);
    assert_eq!(cut_index(&complete.entries, &plan.compacted_up_to_id), None);
    assert!(is_valid_entry_id(&result.id));
    assert!(tree.get(&result.id).is_none());
    assert_eq!(result.parent.as_deref(), Some("e_c7192b01"));
    assert_eq!(result.call_id.as_deref(), Some("tc_2"));
    assert_eq!(result.tool_name.as_deref(), Some("edit"));
    assert_eq!(
        (result.ok, result.interrupted, result.uncertain),
        (Some(false), Some(true), Some(true))
    );
    let summary = result.summary.as_ref().unwrap();
    assert!(summary.contains("中断") && summary.contains("不确定"));
    assert_eq!(fork.entries[5].parent.as_ref(), Some(&result.id));
    assert_eq!(
        tree.get("e_d04e662a").unwrap().parent.as_deref(),
        Some("e_c7192b01")
    );
    let partial = tree.project_lineage("e_a305f819").unwrap();
    assert_eq!(partial.repairs.len(), 2);
    assert_eq!(cut_index(&partial.entries, "e_a305f819"), Some(5));
    assert_eq!(partial.entries[3].call_id.as_deref(), Some("tc_1"));
    assert_eq!(partial.entries[4].call_id.as_deref(), Some("tc_2"));
    assert_eq!(
        tree.project_lineage("e_a305f819").unwrap().entries,
        partial.entries
    );
}

#[test]
fn m0_4_late_or_duplicate_results_do_not_settle_calls() {
    let late = SECOND.replace("e_c7192b01", "e_d04e662a");
    let duplicate = late
        .replace("e_00000000", "e_11111111")
        .replace("e_d04e662a", "e_00000000");
    let tree =
        parse_jsonl(&[ROOT, USER, ASSISTANT, FIRST, STEER, &late, &duplicate].join("\n")).tree;
    let projection = tree.project_lineage("e_11111111").unwrap();
    assert_eq!(projection.repairs.len(), 1);
    assert_eq!(projection.unmatched_results, ["e_00000000", "e_11111111"]);
    assert_eq!(projection.entries.len(), 6);
    assert_eq!(tree.lineage_to("e_11111111").unwrap().len(), 7);
}
