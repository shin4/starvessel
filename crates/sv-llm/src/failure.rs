//! Sort provider failures by what can be done about them. The response text is matched, then dropped.
use crate::LlmError;
use reqwest::header::HeaderMap;
use tokio::time::Duration;

// Account limits also arrive as 429, but waiting a few seconds does not lift them.
const QUOTA: &[&str] = &[
    "insufficient_quota",
    "insufficient balance",
    "insufficient_balance",
    "exceeded_current_quota",
    "enforced_spend_limit_reached",
    "credit balance is too low",
    "billing_error",
    "arrearage",
    "余额不足",
    "已欠费",
    "\"1308\"", // GLM plan limit, resets after hours
];

const OVERFLOW: &[&str] = &[
    "context_length_exceeded",
    "context_window_exceeded",
    "exceeds the context window",
    "context window exceed",
    "exceed context limit",
    "maximum context length",
    "model's context length",
    "greater than the context length",
    "available context size",
    "configured context size",
    "request_too_large",
    "prompt is too long",
    "prompt too long",
    "prompt exceeds max length",
    "input is too long",
    "input token count",
    "maximum prompt length",
    "maximum allowed input length",
    "reduce the length of the messages",
    "exceeded model token limit",
    "range of input length should be",
];

// Only for errors inside a stream, which carry no HTTP status.
const TRANSIENT: &[&str] = &[
    "overloaded",
    "rate_limit",
    "rate limit",
    "too many requests",
    "server_error",
    "internal_error",
    "api_error",
    "unavailable",
];

/// `status` is `None` for an error inside a stream.
pub(crate) fn classify(status: Option<u16>, headers: &HeaderMap, body: &str) -> LlmError {
    let body = body.to_lowercase();
    let has = |patterns: &[&str]| patterns.iter().any(|p| body.contains(p));
    if status == Some(402) || has(QUOTA) {
        return LlmError::QuotaExceeded;
    }
    // A token rate limit can read like an overflow. The status settles it.
    if status == Some(413) || (!matches!(status, Some(401 | 403 | 404 | 429)) && has(OVERFLOW)) {
        return LlmError::ContextOverflow;
    }
    let header = |name: &str| headers.get(name)?.to_str().ok();
    let seconds = |name: &str, unit: f64| {
        let value = header(name)?.trim().parse::<f64>().ok()?;
        Duration::try_from_secs_f64(value * unit).ok()
    };
    let retry = match (status, header("x-should-retry")) {
        (_, Some("true")) => true,
        (_, Some("false")) => false,
        (Some(code), _) => matches!(code, 408 | 409 | 429 | 500..=599),
        (None, _) => has(TRANSIENT),
    };
    match status {
        _ if retry => LlmError::Busy {
            status,
            retry_after: seconds("retry-after-ms", 0.001).or_else(|| seconds("retry-after", 1.0)),
        },
        Some(code) => LlmError::Http(code),
        None => LlmError::Provider,
    }
}
