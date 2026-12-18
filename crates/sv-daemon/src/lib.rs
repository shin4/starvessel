//! Local daemon. Channel privilege is assigned by the transport, never decoded from JSON.
pub mod config;
pub mod executor;
pub mod ipc;
pub mod keychain;
pub mod lock;
pub mod ports;

pub use executor::{AssetScopeUpdate, DispatchReply, EffectExecutor};
pub use ports::{ChannelPrivilege, LiveLlmPort, LiveRuntimePort, LlmPort, RuntimePort};
pub use sv_core::KERNEL_PROTO_VERSION;
pub use sv_types::HelloHandshake;

pub type Result<T> = std::result::Result<T, DaemonError>;

#[derive(Debug, thiserror::Error)]
pub enum DaemonError {
    #[error("此操作仅允许桌面宿主执行")]
    PermissionDenied,
    #[error("请先完成握手并确认协议版本一致")]
    ProtocolMismatch,
    #[error("模型服务主机或端口已变化，请重新授权")]
    HostMismatch,
    #[error("密钥未配置或无法访问钥匙串")]
    Keychain,
    #[error("配置或参数无效")]
    Invalid,
    #[error("会话或确认请求已失效")]
    NotFound,
    #[error("会话仍在运行")]
    Busy,
    #[error("文件或管道操作失败")]
    Io(#[from] std::io::Error),
    #[error("本地操作失败")]
    Runtime(#[from] sv_runtime::RuntimeError),
    #[error("消息格式无效")]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Llm(#[from] sv_llm::LlmError),
}

impl DaemonError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::PermissionDenied => "PERMISSION_DENIED",
            Self::ProtocolMismatch => "PROTOCOL_MISMATCH",
            Self::HostMismatch => "HOST_MISMATCH",
            Self::Keychain => "KEYCHAIN_ERROR",
            Self::NotFound => "NOT_FOUND",
            Self::Busy => "BUSY",
            Self::Invalid | Self::Json(_) => "INVALID_REQUEST",
            Self::Llm(_) => "LLM_ERROR",
            Self::Io(_) | Self::Runtime(_) => "IO_ERROR",
        }
    }
}
