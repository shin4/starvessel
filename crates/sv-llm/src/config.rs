use crate::{Headers, LlmError, ProviderWire};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CacheMode {
    #[default]
    AutoHybrid,
    Explicit,
    Off,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub enum CacheTtl {
    #[default]
    #[serde(rename = "5m")]
    FiveMinutes,
    #[serde(rename = "1h")]
    OneHour,
}

// Keep defaults beside their switches. Unknown switches are configuration errors.
macro_rules! compat {
    ($($key:ident: $ty:ty = $default:expr,)+) => {
        #[derive(Clone, Deserialize)]
        #[serde(default, deny_unknown_fields)]
        pub struct OpenAiChatCompat { $(pub $key: $ty,)+ }
        impl Default for OpenAiChatCompat {
            fn default() -> Self { Self { $($key: $default,)+ } }
        }
    };
}

compat! {
    supports_store: bool = false,
    supports_developer_role: bool = false,
    supports_reasoning_effort: bool = false,
    supports_usage_in_streaming: bool = true,
    max_tokens_field: String = "max_tokens".into(),
    requires_tool_result_name: bool = false,
    requires_assistant_after_tool_result: bool = false,
    requires_thinking_as_text: bool = false,
    requires_mistral_tool_ids: bool = false,
    thinking_format: String = "openai".into(),
    zai_tool_stream: bool = false,
    requires_reasoning_content_on_assistant_messages: bool = false,
    supports_strict_mode: bool = false,
    supports_parallel_tool_calls: bool = false,
    supports_stream_options: bool = true,
    supports_prompt_cache_key: bool = false,
    supports_enable_thinking: bool = false,
    strip_tool_choice_when_empty: bool = true,
    merge_consecutive_system_messages: bool = false,
    merge_consecutive_user_messages: bool = false,
    drop_empty_assistant_content: bool = false,
    tool_arguments_as_string: bool = true,
    parse_inline_think_tags: bool = false,
    allow_empty_tool_arguments: bool = false,
    send_max_tokens: bool = true,
    send_temperature: bool = true,
    prefer_x_api_key_header: bool = false,
    normalize_tool_call_ids: bool = false,
    preserve_reasoning_in_history: bool = true,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderProfile {
    #[serde(skip)]
    pub name: String,
    pub wire: ProviderWire,
    pub base_url: String,
    #[serde(default)]
    pub allow_insecure_lan_http: bool,
    pub connect_timeout_secs: u64,
    pub thinking_idle_timeout_secs: u64,
    #[serde(default)]
    pub cache_mode: CacheMode,
    #[serde(default)]
    pub cache_ttl: CacheTtl,
    #[serde(default)]
    pub extra_body: Value,
    #[serde(default)]
    pub extra_headers: Headers,
    #[serde(flatten)]
    pub compat: OpenAiChatCompat,
}

fn ip_literal(url: &Url) -> Option<std::net::IpAddr> {
    url.host_str()?.trim_matches(['[', ']']).parse().ok()
}

pub fn is_lan_http(url: &Url) -> bool {
    url.scheme() == "http"
        && match ip_literal(url) {
            Some(std::net::IpAddr::V4(ip)) => ip.is_private(),
            Some(std::net::IpAddr::V6(ip)) => ip.is_unique_local(),
            None => false,
        }
}

impl ProviderProfile {
    /// Check only the active profile. Never infer a private network from a DNS suffix.
    pub fn validate_transport(&self) -> Result<(), LlmError> {
        let url = validate_host_binding(&self.base_url, None)?;
        if url.scheme() == "https"
            || url.host_str() == Some("localhost")
            || ip_literal(&url).is_some_and(|ip| ip.is_loopback())
            || (self.allow_insecure_lan_http && is_lan_http(&url))
        {
            return Ok(());
        }
        Err(LlmError::InsecureHttp)
    }
}

pub struct ProvidersConfig {
    pub providers: BTreeMap<String, ProviderProfile>,
}

impl Default for ProvidersConfig {
    fn default() -> Self {
        Self::parse("").expect("invalid built-in providers.toml")
    }
}

impl ProvidersConfig {
    pub fn load(path: impl AsRef<std::path::Path>) -> Result<Self, LlmError> {
        Self::parse(&std::fs::read_to_string(path).map_err(|_| LlmError::Config)?)
    }

    pub fn parse(input: &str) -> Result<Self, LlmError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct File {
            #[serde(default)]
            providers: BTreeMap<String, Value>,
        }
        let read = |s: &str| toml::from_str::<File>(s).map_err(|_| LlmError::Config);
        let mut raw = read(include_str!("../providers.toml"))?.providers;
        for (name, mut entry) in read(input)?.providers {
            let obj = entry.as_object_mut().ok_or(LlmError::Config)?;
            if let Some(compat) = obj.remove("compat") {
                obj.extend(compat.as_object().ok_or(LlmError::Config)?.clone());
            }
            merge(raw.entry(name).or_default(), &entry);
        }
        let mut providers = BTreeMap::new();
        for (name, entry) in raw {
            let mut fields =
                serde_json::json!({"connect_timeout_secs":15,"thinking_idle_timeout_secs":180});
            merge(&mut fields, &entry);
            let mut p: ProviderProfile =
                serde_json::from_value(fields).map_err(|_| LlmError::Config)?;
            validate_host_binding(&p.base_url, None)?;
            if name.is_empty()
                || p.connect_timeout_secs == 0
                || p.thinking_idle_timeout_secs == 0
                || !matches!(
                    p.compat.max_tokens_field.as_str(),
                    "max_tokens" | "max_completion_tokens"
                )
            {
                return Err(LlmError::Config);
            }
            p.name = name.clone();
            providers.insert(name, p);
        }
        Ok(Self { providers })
    }
}

pub(crate) fn merge(dst: &mut Value, src: &Value) {
    if let (Some(dst), Some(src)) = (dst.as_object_mut(), src.as_object()) {
        for (k, v) in src {
            merge(dst.entry(k).or_insert(Value::Null), v);
        }
    } else {
        *dst = src.clone();
    }
}

/// A bare host authorizes only the scheme's default port.
pub fn validate_host_binding(base_url: &str, allowed_host: Option<&str>) -> Result<Url, LlmError> {
    let url = Url::parse(base_url).map_err(|_| LlmError::Config)?;
    if !matches!(url.scheme(), "http" | "https")
        || base_url.contains(['@', '\\', '?', '#'])
        || base_url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
    {
        return Err(LlmError::HostMismatch);
    }
    let host = url.host_str().ok_or(LlmError::Config)?;
    if let Some(allowed) = allowed_host {
        // Reject URL components, whitespace and empty ports before Url can normalize them away.
        if allowed.ends_with(':')
            || !allowed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
        {
            return Err(LlmError::HostMismatch);
        }
        // Match sv-core's literal DNS/IPv4 names. Url would expand e.g. 127.1 to 127.0.0.1.
        if !host.starts_with('[') {
            let name = allowed.split_once(':').map_or(allowed, |(name, _)| name);
            if !name.eq_ignore_ascii_case(host) {
                return Err(LlmError::HostMismatch);
            }
        }
        let bound = Url::parse(&format!("{}://{allowed}", url.scheme()))
            .map_err(|_| LlmError::HostMismatch)?;
        // HTTP(S) authorities lowercase hosts, bracket IPv6 and omit only default ports.
        if url.authority() != bound.authority() {
            return Err(LlmError::HostMismatch);
        }
    }
    Ok(url)
}
