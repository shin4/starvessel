//! StarVessel v2 IPC and JSONL v1 contracts. Only the bindings build enables `ts-export`.

use serde::{Deserialize, Serialize};

pub const PROTO_VERSION: u32 = 1;

// Shared representation for string-valued enums on disk and over IPC.
macro_rules! wire_enum {
    ($($(#[$attr:meta])* pub enum $name:ident { $($variants:tt)* })+) => {$(
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
        #[serde(rename_all = "snake_case")]
        $(#[$attr])*
        pub enum $name { $($variants)* }
    )+};
}

// Tagged unions share snake_case discriminants. UI events also rename their fields.
macro_rules! tagged_enum {
    ($(#[$attr:meta])* pub enum $name:ident { $($variants:tt)* }) => {
        #[derive(Clone, PartialEq, Serialize, Deserialize)]
        #[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
        #[serde(tag = "kind", rename_all = "snake_case")]
        $(#[$attr])*
        pub enum $name { $($variants)* }
    };
}

// Keep omission on the wire and optionality in TS paired. Nullable fields stay in the base.
macro_rules! sparse_record {
    ($(#[$attr:meta])* pub struct $name:ident { $($base:tt)* }
        optional { $(pub $field:ident: Option<$ty:ty>,)+ }
    ) => {
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
        $(#[$attr])*
        pub struct $name {
            $($base)*
            $(
                #[serde(skip_serializing_if = "Option::is_none")]
                #[cfg_attr(feature = "ts-export", ts(optional))]
                pub $field: Option<$ty>,
            )+
        }
    };
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HelloHandshake {
    pub proto_version: u32,
    pub build_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct KeychainStatus {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ModelTarget {
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ModelProvider {
    pub id: String,
    pub host: String,
    pub wire: ProviderWire,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ModelOptions {
    pub default: ModelTarget,
    pub providers: Vec<ModelProvider>,
}

wire_enum! {
    #[derive(Default)]
    pub enum TrustMode { #[default] Ask, Workspace, Trust }
    pub enum TrustScope { Workspace, Session }
    pub enum LoopStage { Assemble, Reason, Check, Act, Next }
    pub enum LoopBeatKind {
        Idle, Assembling, Compacting, Reasoning, Checking, Paused, Acting, Settling, Done
    }
    pub enum ProviderWire {
        #[serde(rename = "openai_chat")]
        OpenAiChat,
        #[serde(rename = "openai_responses")]
        OpenAiResponses,
        AnthropicMessages,
        #[serde(rename = "google_genai")]
        GoogleGenAi,
    }
    pub enum ContextBucketKey { System, RulesAndNotes, FilesAndTools, Conversation }
    pub enum RuleSlot { BeforePrompt, BeforeTool, AfterTool, OnStuck, BeforeStop }
    pub enum RuleScope { Global, Project }
    pub enum RuleActionKind {
        AddContext, Allow, Ask, Skip, EditArgs, AddHint, ContinueWithHint, Pause, Run
    }
    pub enum RuleOnNonZero { FeedStderrToModel, Pause, Ignore }
    pub enum HookKind { Hint, Run }
    pub enum PeerDriver { Acp, Codex }
    pub enum PeerTrackStatus { Running, NeedsConfirm, Done, Cancelled, Uncertain }
    pub enum FileChangeSource {
        #[serde(rename = "starvessel")]
        StarVessel,
        ExternalExec,
        ExternalPeer,
    }
    pub enum SessionEntryType {
        SessionMeta, Notes, User, Assistant, ToolResult, Steer, FollowUp, Feedback, Meta
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct OpaqueThought {
    // May include a provider qualifier, e.g. `openai_chat:deepseek`.
    pub wire: String,
    pub kind: String,
    pub payload: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ThoughtBlock {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub opaque: Option<OpaqueThought>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct TokenUsage {
    #[serde(rename = "in")]
    pub input: u64,
    #[serde(rename = "out")]
    pub output: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub cached_read: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub cached_write: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct EntryContext {
    pub buckets: [u64; 4],
    pub cached_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LoopBeat {
    pub turn_index: u32,
    pub step_index: u32,
    pub stage: LoopStage,
    pub state: LoopBeatKind,
    pub headline: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rationale: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ContextBucketItem {
    pub key: ContextBucketKey,
    pub label: String,
    pub tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub detail_count: Option<u32>,
    pub preview: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ContextDeltaItem {
    pub tokens_delta: i64,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ContextSnapshot {
    pub total_tokens: u64,
    pub limit_tokens: u64,
    pub cached_tokens: u64,
    pub cache_hit_ratio: f64,
    pub buckets: Vec<ContextBucketItem>,
    pub turn_deltas: Vec<ContextDeltaItem>,
}

sparse_record! {
    #[serde(rename_all = "camelCase")]
    pub struct Rule {
        pub id: String,
        pub name: String,
        pub slot: RuleSlot,
        pub scope: RuleScope,
        pub enabled: bool,
        pub action_kind: RuleActionKind,
        pub description: String,
    }
    optional {
        pub argv: Option<Vec<String>>,
        pub modified_glob: Option<String>,
        pub timeout_secs: Option<u64>,
        pub max_triggers_per_run: Option<u32>,
        pub hash_confirmed: Option<bool>,
        pub tool_name: Option<String>,
        pub path_glob: Option<String>,
        pub command_pattern: Option<String>,
        pub content: Option<String>,
        pub on_nonzero: Option<RuleOnNonZero>,
        pub sha256: Option<String>,
    }
}

sparse_record! {
    #[serde(rename_all = "camelCase")]
    pub struct HookApplied {
        pub rule_id: String,
        pub rule_name: String,
        pub slot: RuleSlot,
        pub kind: HookKind,
        pub summary: String,
    }
    optional {
        pub exit_code: Option<i32>,
        pub duration_ms: Option<u64>,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PathFacts {
    pub requested: String,
    pub canonical: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub relative_to_workspace: Option<String>,
    pub inside_workspace: bool,
    pub exists: bool,
    pub is_symlink: bool,
    pub is_config_path: bool,
}

sparse_record! {
    #[serde(rename_all = "camelCase")]
    pub struct ConfirmRequest {
        pub id: String,
        pub session_id: String,
        pub tool_name: String,
        pub title: String,
        pub command_or_path: String,
        pub args_json: String,
        pub trust_mode: TrustMode,
        pub reason: String,
    }
    optional {
        pub is_high_impact: Option<bool>,
        pub is_config_write: Option<bool>,
        pub can_upgrade_to_workspace: Option<bool>,
    }
}

tagged_enum! {
    #[derive(Debug, Eq)]
    #[serde(rename_all_fields = "camelCase")]
    pub enum ConfirmDecision {
        Approve {
            #[serde(skip_serializing_if = "Option::is_none")]
            #[cfg_attr(feature = "ts-export", ts(optional))]
            upgrade_trust_mode: Option<TrustMode>,
        },
        EditAndApprove { edited_args_json: String },
        Skip { reason: String },
        Cancel,
    }
}

tagged_enum! {
    #[derive(Debug, Eq)]
    #[serde(rename_all_fields = "camelCase")]
    pub enum PeerUsage {
        Exact { input_tokens: u64, output_tokens: u64 },
        ExternalSubscription { label: String },
        Unknown,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub id: String,
    pub name: String,
    pub driver: PeerDriver,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PeerTrackUpdate {
    pub track_id: String,
    pub peer_id: String,
    pub peer_name: String,
    pub status: PeerTrackStatus,
    pub elapsed_secs: u64,
    pub handoff_summary: String,
    pub handoff_dir: String,
    pub progress_text: String,
    pub files_touched: u32,
    pub files_planned: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub pending_confirm_label: Option<String>,
    pub usage: PeerUsage,
    pub logs: Vec<String>,
}

tagged_enum! {
    #[derive(Debug, Eq)]
    #[serde(rename_all_fields = "camelCase")]
    pub enum PeerEvent {
        Started {
            track_id: String,
            peer_id: String,
            handoff_summary: String,
            handoff_dir: String,
        },
        Progress {
            track_id: String,
            message: String,
            files_touched: u32,
            files_planned: u32,
        },
        OutputChunk { track_id: String, text: String },
        ConfirmRequested { track_id: String, req: ConfirmRequest, target_paths: Vec<String> },
        Completed { track_id: String, summary: String, usage: PeerUsage },
        Failed { track_id: String, error: String, uncertain: bool },
        Cancelled { track_id: String, uncertain: bool },
    }
}

sparse_record! {
    #[serde(rename_all = "camelCase")]
    pub struct FileChangeItem {
        pub path: String,
        pub added: u32,
        pub removed: u32,
        pub source: FileChangeSource,
    }
    optional {
        pub diff_preview: Option<String>,
        pub reverted: Option<bool>,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ToolCallItem {
    pub id: String,
    pub name: String,
    #[cfg_attr(feature = "ts-export", ts(type = "Record<string, unknown>"))]
    pub args: serde_json::Value,
}

/// Branch-local model projection. Stored only in non-causal JSONL metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct StickyPrefix {
    pub base_system: String,
    pub initial_rules_and_notes: String,
    pub active_system: String,
    pub active_rules: Vec<(String, String)>,
    pub active_notes: Vec<String>,
    pub batches: Vec<(usize, Vec<(ContextBucketKey, String)>)>,
    pub sent_base_msgs: usize,
    pub epoch: Option<(String, String)>,
    pub summary_as_message: bool,
    pub dropped_messages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ContextCheckpoint {
    pub prefix: StickyPrefix,
    pub compacted_up_to_id: Option<String>,
}

sparse_record! {
    /// JSONL v1 retains snake_case even inside an IPC delta. A root always has `parent: null`.
    pub struct SessionEntry {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional))]
        pub v: Option<u32>,
        pub id: String,
        pub parent: Option<String>,
        pub ts: u64,
        #[serde(rename = "type")]
        pub entry_type: SessionEntryType,
    }
    optional {
        pub reparented_from: Option<String>,
        pub title: Option<String>,
        pub workspace: Option<String>,
        pub provider: Option<String>,
        pub model: Option<String>,
        pub turn_index: Option<u32>,
        pub text: Option<String>,
        pub items: Option<Vec<String>>,
        pub thought: Option<ThoughtBlock>,
        pub tool_calls: Option<Vec<ToolCallItem>>,
        pub call_id: Option<String>,
        pub tool_name: Option<String>,
        pub ok: Option<bool>,
        pub summary: Option<String>,
        pub output: Option<String>,
        pub duration_ms: Option<u64>,
        pub blob: Option<String>,
        pub interrupted: Option<bool>,
        pub synthetic: Option<bool>,
        pub uncertain: Option<bool>,
        pub context: Option<EntryContext>,
        pub usage: Option<TokenUsage>,
        pub hook_applied: Option<Vec<HookApplied>>,
        pub changes: Option<Vec<FileChangeItem>>,
        pub peer_track: Option<PeerTrackUpdate>,
        pub branch_label: Option<String>,
        pub checkpoint: Option<ContextCheckpoint>,
        pub queued_kind: Option<SessionEntryType>,
        pub input_id: Option<String>,
    }
}

sparse_record! {
    #[serde(rename_all = "camelCase")]
    pub struct SessionSummary {
        pub id: String,
        pub title: String,
        pub workspace: Option<String>,
        pub model: String,
        pub trust_mode: TrustMode,
        pub updated_at: u64,
        pub jsonl_path: String,
    }
    optional {
        pub provider: Option<String>,
        pub active: Option<bool>,
        pub needs_attention: Option<bool>,
        pub branch_count: Option<u32>,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub session_id: String,
    pub session_title: String,
    pub entry_id: String,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct UndoReport {
    pub restored_files: Vec<String>,
    pub skipped_external: Vec<String>,
}

tagged_enum! {
    #[derive(Debug, Eq)]
    #[serde(rename_all_fields = "camelCase")]
    pub enum StreamDelta {
        TextDelta { entry_id: String, chunk: String },
        ThoughtDelta { entry_id: String, chunk: String },
        EntryAdded { entry: Box<SessionEntry> },
        StreamDone {
            entry_id: String,
            #[serde(skip_serializing_if = "Option::is_none")]
            #[cfg_attr(feature = "ts-export", ts(optional))]
            tokens_generated: Option<u64>,
        },
    }
}

tagged_enum! {
    #[derive(Debug)]
    #[serde(rename_all_fields = "camelCase")]
    pub enum ServerEvent {
        LoopBeat { session_id: String, beat: LoopBeat },
        ContextSnapshot { session_id: String, snapshot: ContextSnapshot },
        HookApplied { session_id: String, hook: HookApplied },
        ConfirmNeeded { session_id: String, req: ConfirmRequest },
        PeerTrack { session_id: String, update: PeerTrackUpdate },
        PeerLog { session_id: String, track_id: String, offset: usize, chunks: Vec<String> },
        Delta { session_id: String, delta: StreamDelta },
    }
}

tagged_enum! {
    #[derive(Eq)]
    pub enum Command {
        Hello { proto_version: u32, build_id: String },
        ListSessions,
        CreateSession { workspace: Option<String> },
        OpenSession { session_id: String },
        ForkSession { session_id: String, from_entry_id: String },
        UndoTurn { session_id: String, turn_entry_id: String },
        SearchSessions { query: String },
        DeleteSession { session_id: String },
        ListModelOptions,
        SetSessionModel { session_id: String, target: Option<ModelTarget> },
        SendMessage {
            #[serde(skip_serializing_if = "Option::is_none")]
            #[cfg_attr(feature = "ts-export", ts(optional))]
            expected: Option<ModelTarget>,
            session_id: String,
            text: String,
            #[serde(skip_serializing_if = "Option::is_none")]
            #[cfg_attr(feature = "ts-export", ts(optional))]
            attachments: Option<Vec<String>>,
        },
        Steer { session_id: String, text: String },
        FollowUp { session_id: String, text: String },
        SetNotes { session_id: String, notes: Vec<String> },
        CancelRun { session_id: String },
        ResolveConfirm { id: String, decision: ConfirmDecision },
        SetTrustMode { session_id: String, mode: TrustMode, scope: TrustScope },
        Subscribe { session_id: String, after_entry_id: Option<String> },
        Unsubscribe { session_id: String },
        ListRules,
        SaveRule { rule: Rule },
        ListPeers,
        DelegatePeer { session_id: String, peer_id: String, task: String },
        KeychainStatus { provider: String },
        KeychainSet { provider: String, api_key: String, allowed_host: String },
        KeychainDelete { provider: String },
    }
}

impl std::fmt::Debug for Command {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Keep the match exhaustive so new commands require a redaction decision.
        macro_rules! debug_commands {
            ($($variant:ident $( { $($field:ident),+ } )?),+ $(,)?) => {
                match self {
                    Self::KeychainSet { provider, api_key: _, allowed_host } => f
                        .debug_struct("KeychainSet")
                        .field("provider", provider)
                        .field("api_key", &"[REDACTED]")
                        .field("allowed_host", allowed_host)
                        .finish(),
                    $(Self::$variant $( { $($field),+ } )? => f
                        .debug_struct(stringify!($variant))
                        $($(.field(stringify!($field), $field))+ )?
                        .finish(),)+
                }
            };
        }

        debug_commands! {
            Hello { proto_version, build_id },
            ListSessions,
            CreateSession { workspace },
            OpenSession { session_id },
            ForkSession { session_id, from_entry_id },
            UndoTurn { session_id, turn_entry_id },
            SearchSessions { query },
            DeleteSession { session_id },
            ListModelOptions,
            SetSessionModel { session_id, target },
            SendMessage { session_id, text, attachments, expected },
            Steer { session_id, text },
            FollowUp { session_id, text },
            SetNotes { session_id, notes },
            CancelRun { session_id },
            ResolveConfirm { id, decision },
            SetTrustMode { session_id, mode, scope },
            Subscribe { session_id, after_entry_id },
            Unsubscribe { session_id },
            ListRules,
            SaveRule { rule },
            ListPeers,
            DelegatePeer { session_id, peer_id, task },
            KeychainStatus { provider },
            KeychainDelete { provider },
        }
    }
}

impl Command {
    /// New commands are private to the desktop stdio pipe until explicitly admitted.
    pub fn is_allowed_on_external_ipc(&self) -> bool {
        matches!(
            self,
            Self::Hello { .. }
                | Self::ListSessions
                | Self::OpenSession { .. }
                | Self::SearchSessions { .. }
                | Self::ListRules
                | Self::ListPeers
                | Self::Subscribe { .. }
                | Self::Unsubscribe { .. }
                | Self::Steer { .. }
                | Self::CancelRun { .. }
        )
    }

    pub fn is_privileged(&self) -> bool {
        !self.is_allowed_on_external_ipc()
    }
}

/// Emit the public roots and their transitive references once, in stable name order.
#[cfg(feature = "ts-export")]
pub fn render_typescript_bindings() -> String {
    use std::{collections::BTreeMap, fmt::Write};
    use ts_rs::{TypeVisitor, TS};

    struct Bindings {
        cfg: ts_rs::Config,
        declarations: BTreeMap<String, String>,
    }

    impl TypeVisitor for Bindings {
        fn visit<T: TS + 'static + ?Sized>(&mut self) {
            if T::output_path().is_some() && !self.declarations.contains_key(&T::ident(&self.cfg)) {
                self.declarations
                    .insert(T::ident(&self.cfg), T::decl(&self.cfg));
                T::visit_dependencies(self);
            }
        }
    }

    let mut bindings = Bindings {
        cfg: ts_rs::Config::new().with_large_int("number"),
        declarations: BTreeMap::new(),
    };
    bindings.visit::<HelloHandshake>();
    bindings.visit::<KeychainStatus>();
    bindings.visit::<ModelOptions>();
    bindings.visit::<ProviderWire>();
    bindings.visit::<PathFacts>();
    bindings.visit::<PeerInfo>();
    bindings.visit::<PeerEvent>();
    bindings.visit::<SessionSummary>();
    bindings.visit::<SearchHit>();
    bindings.visit::<UndoReport>();
    bindings.visit::<ServerEvent>();
    bindings.visit::<Command>();

    let mut out = String::from(
        "// This file is auto-generated by `scripts/export-bindings.sh` from `crates/sv-types`.\n\
         // Do not edit manually; modify Rust types in `crates/sv-types` and re-run `scripts/export-bindings.sh`.\n\n",
    );
    for declaration in bindings.declarations.into_values() {
        writeln!(out, "export {declaration}").unwrap();
    }
    out.push_str("export type DaemonCommand = Command;\n");
    out
}

#[cfg(test)]
mod tests;
