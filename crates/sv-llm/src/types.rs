use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeMap, time::Duration};
pub use sv_types::{OpaqueThought, ProviderWire, ThoughtBlock, TokenUsage, ToolCallItem};

pub type Headers = BTreeMap<String, String>;

#[derive(Clone, Default)]
pub struct LlmRequest {
    pub model: String,
    pub system: Vec<SystemSegment>,
    pub messages: Vec<LlmMessage>,
    pub tools: Vec<ToolDefinition>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub thinking: Option<Thinking>,
    pub prompt_cache_key: Option<String>,
    pub extra_body: Value,
    pub extra_headers: Headers,
}

#[derive(Clone)]
pub struct Thinking {
    pub enabled: bool,
    pub effort: Option<String>,
    pub budget_tokens: Option<u32>,
}

#[derive(Clone)]
pub struct SystemSegment {
    pub text: String,
    pub cacheable: bool,
}

#[derive(Clone)]
pub enum LlmMessage {
    User(String),
    Assistant {
        text: String,
        thought: Option<ThoughtBlock>,
        tool_calls: Vec<ToolCallItem>,
    },
    ToolResult {
        id: String,
        name: String,
        output: String,
    },
}

#[derive(Clone, Serialize)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FinishReason {
    Stop,
    ToolCalls,
    Length,
    ContentFilter,
    Other(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmStreamEvent {
    TextDelta(String),
    ThoughtDelta(String),
    ToolCallDelta {
        index: usize,
        id: String,
        name: String,
        arguments: String,
    },
    Usage(TokenUsage),
    Done {
        finish_reason: FinishReason,
        assembled_thought: Option<ThoughtBlock>,
        tool_calls: Vec<ToolCallItem>,
        usage: Option<TokenUsage>,
        truncated_tool_calls: bool,
    },
}

// Never retain raw provider responses, URLs, headers, TOML or transport errors.
#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum LlmError {
    #[error("模型服务配置无效")]
    Config,
    #[error("模型服务地址与已授权主机不符")]
    HostMismatch,
    #[error("请使用 HTTPS。局域网私有 IP 使用明文 HTTP 需在 providers.toml 中显式启用 allow_insecure_lan_http")]
    InsecureHttp,
    #[error("连接或等待首字节超时")]
    ConnectTimeout,
    #[error("响应流空闲超时")]
    StreamIdleTimeout,
    #[error("模型服务连接失败")]
    Transport,
    #[error("模型服务返回 HTTP {0}")]
    Http(u16),
    #[error("模型服务限流或暂时不可用{}，请稍后再试", .status.map_or(String::new(), |s| format!("（HTTP {s}）")))]
    Busy {
        status: Option<u16>,
        retry_after: Option<Duration>,
    },
    #[error("模型服务额度已用完，请检查余额或套餐")]
    QuotaExceeded,
    #[error("上下文超出模型上限")]
    ContextOverflow,
    #[error("模型服务返回错误")]
    Provider,
    #[error("响应流格式无效")]
    Protocol,
    #[error("响应流意外中断")]
    UnexpectedEof,
    #[error("工具调用不完整或参数无效")]
    InvalidToolCall,
}
