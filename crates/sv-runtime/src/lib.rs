//! Route A tools, process supervision, session I/O and outbound peers.
//! Call blocking filesystem operations off the async loop.

pub mod diff;
#[cfg(target_os = "macos")]
mod login_path;
pub mod path_facts;
pub mod peer;
pub mod process;
pub mod storage;
pub mod tools;
pub mod undo;

#[cfg(target_os = "macos")]
pub use login_path::adopt_login_path;
pub use peer::{discover_local_peers, AgentPeer, CancelOutcome, HandoffSpec, PeerSessionHandle};
pub use process::{
    build_scrubbed_env, probe_default_shell, resolve_windows_shell_from, run_exec,
    run_static_rule_argv, ExecOutput, ExecSpec, RuleRunOutput, RuleRunSpec, ShellSpec,
    SupervisedChild, MAX_RULE_RUN_TIMEOUT, RULE_FEEDBACK_MAX_BYTES,
};
pub use sv_types::HelloHandshake;
pub use tools::{dispatch_tool, ToolDispatchRequest, ToolExecution};

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Walk(#[from] ignore::Error),
    #[error(transparent)]
    Pattern(#[from] grep_regex::Error),
    #[error("路径超出工作区或目标已变化")]
    OutsideWorkspace,
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{0}")]
    ConfirmationRequired(&'static str),
}

pub type Result<T> = std::result::Result<T, RuntimeError>;

fn check_id(id: &str) -> Result<()> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(RuntimeError::Invalid("文件标识不合法"));
    }
    Ok(())
}

fn hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests;
