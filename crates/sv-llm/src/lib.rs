//! Four outbound SSE wires. Only the transport sees the host-bound credential.
pub mod config;
mod failure;
mod stream;
pub mod thought;
pub mod types;
pub mod watchdog;
pub mod wires;

pub use config::*;
use futures_util::stream::BoxStream;
use reqwest::{header::HeaderValue, redirect::Policy, Client};
pub use thought::wire_family_tag;
use tokio::time::{timeout_at, Duration, Instant};
pub use types::*;
pub use watchdog::watchdog_stream;
pub use wires::{build_request, parse_sse, WireRequest};

pub type EventStream<'a> = BoxStream<'a, Result<LlmStreamEvent, LlmError>>;

pub struct LlmClient(Client);

impl LlmClient {
    pub fn new() -> Result<Self, LlmError> {
        Client::builder()
            .redirect(Policy::none())
            .build()
            .map(Self)
            .map_err(|_| LlmError::Transport)
    }

    /// Prepare the exact HTTP request without starting network I/O.
    pub fn prepare(
        &self,
        p: &ProviderProfile,
        r: &LlmRequest,
        api_key: Option<&str>,
        allowed_host: Option<&str>,
    ) -> Result<reqwest::Request, LlmError> {
        validate_host_binding(&p.base_url, allowed_host)?;
        let mut req = build_request(p, r)?;
        if let Some(key) = api_key {
            if allowed_host.is_none() || key.is_empty() {
                return Err(LlmError::HostMismatch);
            }
            let (name, prefix) = match p.wire {
                ProviderWire::AnthropicMessages => ("x-api-key", ""),
                ProviderWire::GoogleGenAi => ("x-goog-api-key", ""),
                ProviderWire::OpenAiChat if p.compat.prefer_x_api_key_header => ("x-api-key", ""),
                _ => ("authorization", "Bearer "),
            };
            let mut value =
                HeaderValue::from_str(&format!("{prefix}{key}")).map_err(|_| LlmError::Config)?;
            value.set_sensitive(true);
            req.headers.insert(name, value);
        }
        self.0
            .post(req.url)
            .headers(req.headers)
            .json(&req.body)
            .build()
            .map_err(|_| LlmError::Config)
    }

    pub async fn stream(
        &self,
        p: &ProviderProfile,
        r: &LlmRequest,
        api_key: Option<&str>,
        allowed_host: Option<&str>,
    ) -> Result<EventStream<'static>, LlmError> {
        p.validate_transport()?;
        let post = self.prepare(p, r, api_key, allowed_host)?;
        let deadline = Instant::now() + Duration::from_secs(p.connect_timeout_secs);
        let mut response = timeout_at(deadline, self.0.execute(post))
            .await
            .map_err(|_| LlmError::ConnectTimeout)?
            .map_err(|_| LlmError::Transport)?;
        if !response.status().is_success() {
            // Enough of the body to name the cause. A body that stalls must not hide the status.
            let mut body = Vec::new();
            while body.len() < 16 * 1024 {
                match timeout_at(deadline, response.chunk()).await {
                    Ok(Ok(Some(bytes))) => body.extend_from_slice(&bytes),
                    _ => break,
                }
            }
            let status = Some(response.status().as_u16());
            let body = String::from_utf8_lossy(&body);
            return Err(failure::classify(status, response.headers(), &body));
        }
        // The first body byte shares the original deadline with DNS, TLS and headers.
        let bytes = watchdog_stream(
            response.bytes_stream(),
            deadline.saturating_duration_since(Instant::now()),
            Duration::from_secs(p.thinking_idle_timeout_secs),
        );
        Ok(stream::decode(p, bytes))
    }
}
