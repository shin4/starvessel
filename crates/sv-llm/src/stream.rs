use crate::wires::*;
use crate::*;
use bytes::Bytes;
use eventsource_stream::{EventStreamError, Eventsource};
use futures_util::{stream, Stream, StreamExt};
use serde_json::Value;
use std::collections::{BTreeMap, VecDeque};

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    args: String,
}

#[derive(Default)]
pub(crate) struct State {
    pub compat: OpenAiChatCompat,
    family: String,
    pub pending: String,
    pub thinking: bool,
    pub thoughts: BTreeMap<usize, ThoughtBlock>,
    pub calls_seen: usize,
    pub block: Option<(usize, String)>,
    calls: BTreeMap<usize, Call>,
    pub reason: Option<FinishReason>,
    pub done: bool,
    usage: Option<TokenUsage>,
    events: VecDeque<LlmStreamEvent>,
}

impl State {
    /// Find the call a delta without `index` belongs to. A new ID starts a new call.
    pub fn slot(&self, pos: usize, alone: bool, id: &str) -> usize {
        let last = self.calls.last_key_value().map(|(&i, _)| i);
        if id.is_empty() {
            // A lone fragment continues the latest call.
            return last.filter(|_| alone).unwrap_or(pos);
        }
        let same = self.calls.iter().find(|(_, c)| c.id == id);
        same.map_or(last.map_or(0, |i| i + 1), |(&i, _)| i)
    }

    pub fn end_tool(&mut self, i: usize) {
        if let Some(call) = self.calls.get_mut(&i).filter(|c| c.args.is_empty()) {
            call.args = "{}".into();
        }
    }

    pub fn text(&mut self, text: &str) {
        if !text.is_empty() {
            self.events
                .push_back(LlmStreamEvent::TextDelta(text.into()));
        }
    }

    pub fn thought(&mut self, index: usize, text: &str, kind: &str, payload: &str) {
        if text.is_empty() && payload.is_empty() {
            return;
        }
        let thought = self.thoughts.entry(index).or_default();
        if !text.is_empty() {
            thought.summary.get_or_insert_default().push_str(text);
            self.events
                .push_back(LlmStreamEvent::ThoughtDelta(text.into()));
        }
        if !payload.is_empty() {
            let opaque = thought.opaque.get_or_insert_with(|| OpaqueThought {
                wire: self.family.clone(),
                kind: kind.into(),
                payload: String::new(),
            });
            opaque.payload.push_str(payload);
        }
    }

    // Deltas append. Responses also sends complete snapshots that must not be appended twice.
    pub fn tool(&mut self, index: usize, id: &str, name: &str, args: &str, snapshot: bool) {
        let call = self.calls.entry(index).or_default();
        if snapshot
            && args == call.args
            && (id.is_empty() || id == call.id)
            && (name.is_empty() || name == call.name)
        {
            return;
        }
        if !id.is_empty() {
            call.id = id.into();
        }
        if !name.is_empty() && name != call.name {
            if snapshot {
                call.name.clear();
            }
            call.name.push_str(name);
        }
        let delta = if snapshot && !args.is_empty() {
            let suffix = args.strip_prefix(&call.args).unwrap_or_default();
            call.args = args.into();
            suffix
        } else {
            call.args.push_str(args);
            args
        };
        self.events.push_back(LlmStreamEvent::ToolCallDelta {
            index,
            id: call.id.clone(),
            name: call.name.clone(),
            arguments: delta.into(),
        });
    }

    pub fn usage(&mut self, u: &Value) {
        if !u.is_object() {
            return;
        }
        let usage = self.usage.get_or_insert_default();
        let number = |fields: &[&str]| fields.iter().find_map(|key| u.pointer(key)?.as_u64());
        if let Some(input) = number(&["/prompt_tokens", "/input_tokens", "/promptTokenCount"]) {
            usage.input = input;
        }
        if let Some(output) = number(&[
            "/completion_tokens",
            "/output_tokens",
            "/candidatesTokenCount",
        ]) {
            usage.output = output.saturating_add(u["thoughtsTokenCount"].as_u64().unwrap_or(0));
        }
        usage.cached_read = number(&[
            "/prompt_cache_hit_tokens",
            "/prompt_tokens_details/cached_tokens",
            "/input_tokens_details/cached_tokens",
            "/cache_read_input_tokens",
            "/cachedContentTokenCount",
            "/cached_tokens",
        ])
        .or(usage.cached_read);
        usage.cached_write = u["cache_creation_input_tokens"]
            .as_u64()
            .or(usage.cached_write);
        self.events.push_back(LlmStreamEvent::Usage(usage.clone()));
    }

    pub fn finish(&mut self, reason: &str) {
        use FinishReason::*;
        if self.reason == Some(Length) {
            return;
        }
        self.reason = Some(match reason {
            "length" | "max_tokens" | "max_output_tokens" | "MAX_TOKENS" => Length,
            "tool_calls" | "tool_use" | "function_call" => ToolCalls,
            "stop" | "STOP" | "end_turn" | "stop_sequence" | "completed" => Stop,
            "content_filter" | "refusal" | "SAFETY" | "RECITATION" | "BLOCKLIST"
            | "PROHIBITED_CONTENT" => ContentFilter,
            other => Other(other.into()),
        });
    }

    fn complete(&mut self) -> Result<(), LlmError> {
        use FinishReason::*;
        let mut finish_reason = self.reason.take().ok_or(LlmError::UnexpectedEof)?;
        if self.block.is_some() && finish_reason != Length {
            return Err(LlmError::UnexpectedEof);
        }
        let has_calls = !self.calls.is_empty();
        if has_calls && finish_reason == Stop {
            finish_reason = ToolCalls;
        }
        let truncated_tool_calls = has_calls && finish_reason == Length;
        let mut tool_calls = Vec::new();
        // A length stop invalidates the entire batch, even syntactically valid prefixes.
        if finish_reason == ToolCalls {
            for (_, mut call) in std::mem::take(&mut self.calls) {
                if call.args.trim().is_empty() && self.compat.allow_empty_tool_arguments {
                    call.args = "{}".into();
                }
                let args: Value = serde_json::from_str(&call.args)
                    .or_else(|_| serde_json::from_str(&repair(&call.args)))
                    .map_err(|_| LlmError::InvalidToolCall)?;
                if !args.is_object() || call.id.is_empty() || call.name.is_empty() {
                    return Err(LlmError::InvalidToolCall);
                }
                tool_calls.push(ToolCallItem {
                    id: call.id,
                    name: call.name,
                    args,
                });
            }
            if tool_calls.is_empty() {
                return Err(LlmError::InvalidToolCall);
            }
        }
        let assembled_thought = thought::assemble(std::mem::take(&mut self.thoughts));
        self.events.push_back(LlmStreamEvent::Done {
            finish_reason,
            tool_calls,
            truncated_tool_calls,
            assembled_thought,
            usage: self.usage.take(),
        });
        Ok(())
    }
}

/// An error reported inside a stream has no HTTP status or headers.
pub(crate) fn provider_error(data: &Value) -> LlmError {
    crate::failure::classify(None, &Default::default(), &data.to_string())
}

/// Escape what models leave raw inside JSON strings: control characters and stray backslashes.
/// Never guess at missing text, so a truncated call still fails.
fn repair(json: &str) -> String {
    let mut out = String::with_capacity(json.len() + 16);
    let mut quoted = false;
    let mut chars = json.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => quoted = !quoted,
            '\\' if quoted => {
                let rest = chars.as_str().as_bytes();
                let valid = match rest.first() {
                    Some(b'u') => rest.len() > 4 && rest[1..5].iter().all(u8::is_ascii_hexdigit),
                    Some(next) => b"\"\\/bfnrt".contains(next),
                    None => false,
                };
                out.push('\\');
                out.push(if valid { chars.next().unwrap() } else { '\\' });
                continue;
            }
            c if quoted && c < ' ' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
                continue;
            }
            _ => {}
        }
        out.push(c);
    }
    out
}

pub(crate) fn decode<'a>(
    p: &ProviderProfile,
    bytes: impl Stream<Item = Result<Bytes, LlmError>> + Send + 'a,
) -> EventStream<'a> {
    let frame = match p.wire {
        ProviderWire::OpenAiChat => openai_chat::frame,
        ProviderWire::OpenAiResponses => openai_responses::frame,
        ProviderWire::AnthropicMessages => anthropic_messages::frame,
        ProviderWire::GoogleGenAi => google_genai::frame,
    };
    let state = State {
        family: wire_family_tag(p),
        compat: p.compat.clone(),
        ..Default::default()
    };
    stream::try_unfold(
        (Box::pin(bytes.eventsource()), state),
        move |(mut input, mut s)| async move {
            loop {
                if let Some(event) = s.events.pop_front() {
                    return Ok(Some((event, (input, s))));
                }
                if s.done {
                    return Ok(None);
                }
                match input.next().await {
                    Some(Ok(event)) if event.data.trim() != "[DONE]" => {
                        let mut data: Value =
                            serde_json::from_str(&event.data).map_err(|_| LlmError::Protocol)?;
                        if !data.is_object() {
                            return Err(LlmError::Protocol);
                        }
                        if data["type"].is_null() {
                            data["type"] = Value::String(event.event);
                        }
                        if data["type"] == "error" || !data["error"].is_null() {
                            return Err(provider_error(&data));
                        }
                        frame(&mut s, &data)?;
                    }
                    Some(Err(EventStreamError::Transport(err))) => return Err(err),
                    Some(Err(_)) => return Err(LlmError::Protocol),
                    _ => s.done = true,
                }
                if s.done {
                    s.complete()?;
                }
            }
        },
    )
    .boxed()
}
