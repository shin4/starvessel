use crate::stream::State;
use crate::thought::{matching, signed_blocks};
use crate::*;
use bytes::Bytes;
use futures_util::{stream, Stream, StreamExt};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, HOST},
    Url,
};
use serde_json::{json, Value};

pub struct WireRequest {
    pub url: Url,
    pub headers: HeaderMap,
    pub body: Value,
}

pub fn build_request(p: &ProviderProfile, r: &LlmRequest) -> Result<WireRequest, LlmError> {
    let (path, mut body) = match p.wire {
        ProviderWire::OpenAiChat => ("chat/completions".into(), openai_chat::body(p, r)),
        ProviderWire::OpenAiResponses => ("responses".into(), openai_responses::body(p, r)),
        ProviderWire::AnthropicMessages => ("v1/messages".into(), anthropic_messages::body(p, r)),
        ProviderWire::GoogleGenAi => {
            if r.model.contains(['/', '\\', '?', '#', '%']) {
                return Err(LlmError::Config);
            }
            (
                format!("models/{}:streamGenerateContent", r.model),
                google_genai::body(p, r),
            )
        }
    };
    let mut url = validate_host_binding(&p.base_url, None)?;
    let base = url.path().trim_end_matches('/');
    let path = if base.ends_with("/v1") {
        path.trim_start_matches("v1/")
    } else {
        &path
    };
    url.set_path(&format!("{base}/{path}"));
    if p.wire == ProviderWire::GoogleGenAi {
        url.set_query(Some("alt=sse"));
    }
    let mut headers = HeaderMap::new();
    headers.insert("accept", HeaderValue::from_static("text/event-stream"));
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    if p.wire == ProviderWire::AnthropicMessages {
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    }
    for (key, v) in p.extra_headers.iter().chain(&r.extra_headers) {
        let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| LlmError::Config)?;
        if name == HOST {
            return Err(LlmError::HostMismatch);
        }
        let mut value = HeaderValue::from_str(v).map_err(|_| LlmError::Config)?;
        value.set_sensitive(true);
        headers.insert(name, value);
    }
    for extra in [&p.extra_body, &r.extra_body] {
        if !extra.is_null() {
            if !extra.is_object() {
                return Err(LlmError::Config);
            }
            merge(&mut body, extra);
        }
    }
    Ok(WireRequest { url, headers, body })
}

pub fn parse_sse<'a, E>(
    p: &ProviderProfile,
    bytes: impl Stream<Item = Result<Bytes, E>> + Send + 'a,
) -> EventStream<'a> {
    crate::stream::decode(p, bytes.map(|chunk| chunk.map_err(|_| LlmError::Transport)))
}

// Per-wire entry points guard against accidentally relabelling a foreign signature.
macro_rules! wire {
    ($wire:ident) => {
        pub fn build_request(p: &ProviderProfile, r: &LlmRequest) -> Result<WireRequest, LlmError> {
            if p.wire != ProviderWire::$wire {
                return Err(LlmError::Config);
            }
            super::build_request(p, r)
        }
        pub fn parse_sse<'a, E>(
            p: &ProviderProfile,
            bytes: impl Stream<Item = Result<Bytes, E>> + Send + 'a,
        ) -> EventStream<'a> {
            if p.wire != ProviderWire::$wire {
                return stream::iter([Err(LlmError::Config)]).boxed();
            }
            super::parse_sse(p, bytes)
        }
    };
}

pub mod anthropic_messages;
pub mod google_genai;
pub mod openai_chat;
pub mod openai_responses;

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}
fn index(value: &Value) -> usize {
    value.as_u64().unwrap_or(0) as usize
}
fn optional(body: &mut Value, field: &str, value: Option<impl serde::Serialize>) {
    if let Some(value) = value {
        body[field] = json!(value);
    }
}
