use super::*;
use serde_json::{json, Value};

fn round_trip<T: serde::de::DeserializeOwned + Serialize>(wire: Value) -> T {
    let parsed = serde_json::from_value::<T>(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), wire);
    parsed
}

#[test]
fn jsonl_v1_preserves_root_branches_and_tool_results() {
    for line in include_str!("../tests/fixtures/session-v1.jsonl").lines() {
        let entry: SessionEntry = serde_json::from_str(line).unwrap();
        let expected: Value = serde_json::from_str(line).unwrap();
        assert_eq!(serde_json::to_value(entry).unwrap(), expected);
    }
    round_trip::<SessionEntry>(json!({"id":"e_917adb82","parent":"e_f82b119c","ts":3,
        "type":"follow_up","text":"继续","turn_index":2,"branch_label":"分支"}));
    round_trip::<SessionEntry>(json!({"id":"e_171eb9b2","parent":null,"ts":4,"type":"meta",
        "usage":{"in":1,"out":0,"cached_read":1,"cached_write":0}}));
    round_trip::<SessionEntry>(json!({"id":"e_d04e662a","parent":"e_c7192b01","ts":5,
        "type":"tool_result","reparented_from":"e_91c20e44","call_id":"tc_2","tool_name":"edit",
        "duration_ms":12,"ok":false,"output":"","interrupted":true,"uncertain":true}));
    let short = json!({"buckets":[1,2,3],"cached_tokens":0});
    assert!(serde_json::from_value::<EntryContext>(short).is_err());
}

#[test]
fn handshake_and_nullable_workspace() {
    assert_eq!(PROTO_VERSION, 1);
    assert_eq!(TrustMode::default(), TrustMode::Ask);
    round_trip::<HelloHandshake>(json!({"protoVersion":1,"buildId":"dev"}));
    round_trip::<KeychainStatus>(json!({"configured":false}));
    round_trip::<SessionSummary>(json!({"id":"s","title":"会话","workspace":null,
        "model":"m","trustMode":"ask","updatedAt":0,"jsonlPath":"s.jsonl"}));
}

#[test]
fn external_ipc_allows_only_the_nine_public_commands() {
    for wire in [
        json!({"kind":"hello","proto_version":1,"build_id":"dev"}),
        json!({"kind":"list_sessions"}),
        json!({"kind":"open_session","session_id":"s"}),
        json!({"kind":"search_sessions","query":"鉴权"}),
        json!({"kind":"list_rules"}),
        json!({"kind":"subscribe","session_id":"s","after_entry_id":null}),
        json!({"kind":"unsubscribe","session_id":"s"}),
        json!({"kind":"steer","session_id":"s","text":"暂停"}),
        json!({"kind":"cancel_run","session_id":"s"}),
    ] {
        let cmd = round_trip::<Command>(wire);
        assert!(cmd.is_allowed_on_external_ipc());
        assert!(!cmd.is_privileged());
    }
}

#[test]
fn mutations_and_keychain_access_require_private_stdio() {
    for wire in [
        json!({"kind":"create_session","workspace":null}),
        json!({"kind":"create_session","workspace":"/work"}),
        json!({"kind":"fork_session","session_id":"s","from_entry_id":"e"}),
        json!({"kind":"undo_turn","session_id":"s","turn_entry_id":"e"}),
        json!({"kind":"delete_session","session_id":"s"}),
        json!({"kind":"list_model_options"}),
        json!({"kind":"set_provider_endpoint","expected":{"id":"p","wire":"openai_chat","host":"example.org",
            "base_url":"https://example.org","allow_insecure_lan_http":false},
            "base_url":"https://example.org/v1","allow_insecure_lan_http":false}),
        json!({"kind":"set_session_model","session_id":"s","target":null}),
        json!({"kind":"set_session_model","session_id":"s","target":{"provider":"deepseek","model":"deepseek-flash"}}),
        json!({"kind":"send_message","session_id":"s","text":"你好"}),
        json!({"kind":"send_message","session_id":"s","text":"","attachments":["a.png"]}),
        json!({"kind":"set_notes","session_id":"s","notes":["笔记"]}),
        json!({"kind":"resolve_confirm","id":"c","decision":{"kind":"approve"}}),
        json!({"kind":"resolve_confirm","id":"c","decision":{"kind":"approve","upgradeTrustMode":"workspace"}}),
        json!({"kind":"resolve_confirm","id":"c","decision":{"kind":"edit_and_approve","editedArgsJson":"{}"}}),
        json!({"kind":"set_trust_mode","session_id":"s","mode":"trust","scope":"session"}),
        json!({"kind":"save_rule","rule":{"id":"r","name":"检查","slot":"before_stop","scope":"global",
            "enabled":true,"description":"","actionKind":"run","argv":["cargo","check"],
            "onNonzero":"feed_stderr_to_model","timeoutSecs":30,"maxTriggersPerRun":2}}),
        json!({"kind":"keychain_status","provider":"p"}),
        json!({"kind":"keychain_set","provider":"p","api_key":"test","allowed_host":"example.org"}),
        json!({"kind":"keychain_delete","provider":"p"}),
    ] {
        let cmd = round_trip::<Command>(wire);
        assert!(cmd.is_privileged());
        assert!(!cmd.is_allowed_on_external_ipc());
    }
    assert!(serde_json::from_str::<Command>(r#"{"kind":"keychain_get","provider":"p"}"#).is_err());
}

#[test]
fn keychain_set_debug_redacts_api_key() {
    let api_key = "secret-for-redaction-test";
    let command = Command::KeychainSet {
        provider: "p".into(),
        api_key: api_key.into(),
        allowed_host: "example.org".into(),
    };

    for debug in [format!("{command:?}"), format!("{command:#?}")] {
        assert!(!debug.contains(api_key));
        assert!(debug.contains(r#"api_key: "[REDACTED]""#));
    }
}

fn confirm_request() -> Value {
    json!({"id":"c","sessionId":"s","toolName":"edit","title":"确认","commandOrPath":"a",
        "argsJson":"{}","trustMode":"ask","reason":"写入","isConfigWrite":true})
}

#[test]
fn retired_commands_and_live_events_are_rejected() {
    for cmd in [
        json!({"kind":"list_peers"}),
        json!({"kind":"delegate_peer","session_id":"s","peer_id":"p","task":"检查"}),
        json!({"kind":"follow_up","session_id":"s","text":"继续"}),
    ] {
        assert!(serde_json::from_value::<Command>(cmd).is_err());
    }
    assert!(serde_json::from_value::<ServerEvent>(json!({
        "kind":"peer_log","sessionId":"s","trackId":"t","offset":0,"chunks":["日志"]
    }))
    .is_err());
}

#[test]
fn server_events_keep_camel_case_around_jsonl_entries() {
    let req = confirm_request();
    let hook = json!({"ruleId":"r","ruleName":"检查","slot":"after_tool","kind":"run",
        "summary":"通过","exitCode":0,"durationMs":10});
    let track = json!({"trackId":"t","peerId":"p","peerName":"助手","status":"needs_confirm",
        "elapsedSecs":2,"handoffSummary":"","handoffDir":".","progressText":"等待确认",
        "filesTouched":0,"filesPlanned":1,"usage":{"kind":"exact","inputTokens":4,"outputTokens":2},"logs":[]});
    for event in [
        json!({"kind":"loop_beat","sessionId":"s","beat":{"turnIndex":1,"stepIndex":2,
            "stage":"check","state":"paused","headline":"等待确认"}}),
        json!({"kind":"context_snapshot","sessionId":"s","snapshot":{"totalTokens":10,
            "limitTokens":100,"cachedTokens":5,"cacheHitRatio":0.5,"buckets":[{"key":"rules_and_notes",
            "label":"规则","tokens":10,"detailCount":1,"preview":[]}],"turnDeltas":[{"tokensDelta":-2,"label":"精简"}]}}),
        json!({"kind":"hook_applied","sessionId":"s","hook":hook}),
        json!({"kind":"confirm_needed","sessionId":"s","req":req}),
    ] {
        round_trip::<ServerEvent>(event);
    }
    for delta in [
        json!({"kind":"text_delta","entryId":"e","chunk":"文"}),
        json!({"kind":"thought_delta","entryId":"e","chunk":"思"}),
        json!({"kind":"entry_added","entry":{"type":"assistant","id":"e","ts":1,"parent":"p",
            "hook_applied":[hook],"peer_track":track,"changes":[{"path":"a","added":1,
            "removed":0,"source":"starvessel","diffPreview":"+a"}]}}),
        json!({"kind":"stream_done","entryId":"e"}),
        json!({"kind":"stream_done","entryId":"e","tokensGenerated":4}),
    ] {
        round_trip::<ServerEvent>(json!({"kind":"delta","sessionId":"s","delta":delta}));
    }
}

#[cfg(all(test, feature = "ts-export"))]
#[test]
fn export_bindings() {
    let rendered = render_typescript_bindings();
    assert_eq!(rendered, render_typescript_bindings());
    let names = "Command ConfirmDecision ConfirmRequest ContextBucketItem ContextBucketKey ContextCheckpoint
        ContextDeltaItem ContextSnapshot EntryContext FileChangeItem FileChangeSource HelloHandshake
        HookApplied HookKind KeychainStatus LoopBeat LoopBeatKind LoopStage ModelOptions ModelProvider ModelTarget OpaqueThought PathFacts
        PeerTrackStatus PeerTrackUpdate PeerUsage ProviderWire Rule
        RuleActionKind RuleOnNonZero RuleScope RuleSlot SearchHit ServerEvent SessionEntry
        SessionEntryType SessionSummary StickyPrefix StreamDelta ThoughtBlock TokenUsage ToolCallItem TrustMode
        TrustScope UndoReport DaemonCommand";
    let exports = rendered
        .lines()
        .filter_map(|s| s.strip_prefix("export type "));
    let actual: Vec<_> = exports.map(|s| s.split_once(" = ").unwrap().0).collect();
    assert_eq!(actual, names.split_whitespace().collect::<Vec<_>>());
    assert!(!rendered.contains("bigint"));
    for field in [
        "export type DaemonCommand = Command;",
        "parent: string | null",
        "workspace: string | null",
        "after_entry_id: string | null",
        "args: Record<string, unknown>",
        "tool_calls?: Array<ToolCallItem>",
        "tokensGenerated?: number",
        "upgradeTrustMode?: TrustMode",
        "allowed_host: string",
    ] {
        assert!(rendered.contains(field), "{field}");
    }
    if let Some(out_path) = std::env::var_os("SV_BINDINGS_OUT") {
        let path = std::path::PathBuf::from(out_path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("create bindings output directory");
        }
        std::fs::write(path, rendered).expect("write TypeScript bindings");
    }
}

#[test]
fn every_advertised_builtin_decodes_its_schema_and_has_the_expected_access() {
    use tools::{Access::*, ToolArgs};
    let expected = [
        ("read", Read),
        ("write", Write),
        ("edit", Write),
        ("grep", Read),
        ("find", Read),
        ("exec", Exec),
    ];
    assert_eq!(tools::BUILTINS.len(), expected.len());
    for (name, access) in expected {
        let tool = tools::BUILTINS.iter().find(|t| t.name == name).unwrap();
        assert_eq!(tools::access(name), Some(access));
        let mut fields: Value = tool
            .fields
            .iter()
            .map(|field| (field.to_string(), json!("value")))
            .collect();
        assert!(serde_json::from_value::<ToolArgs>(json!({(name): fields})).is_ok());
        fields["unknown"] = json!("value");
        assert!(serde_json::from_value::<ToolArgs>(json!({(name): fields})).is_err());
    }
    assert_eq!(tools::access("unknown"), None);
    for args in [
        json!({"find":{"pattern":"*.rs"}}),
        json!({"grep":{"pattern":"fn"}}),
        json!({"edit":{"path":"a","old_text":"a","new_text":"b"}}),
        json!({"write":{"path":"a","content":"b"}}),
    ] {
        assert!(serde_json::from_value::<ToolArgs>(args).is_ok());
    }
}
