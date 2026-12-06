use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::http::HeaderMap;
use serde_json::Value;
use uuid::Uuid;

use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::routes::chat::{ChatCompletionBody, ClientMessage};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WireMode {
    Native,
    OpenAi,
    Responses,
}

impl WireMode {
    #[must_use]
    pub const fn error_family(self) -> gateway_core::error_family::ErrorFamily {
        match self {
            WireMode::Native => gateway_core::error_family::ErrorFamily::House,
            WireMode::OpenAi | WireMode::Responses => {
                gateway_core::error_family::ErrorFamily::OpenAi
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WireUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub cached_tokens: u32,
    pub reasoning_tokens: u32,
}

impl WireUsage {
    #[must_use]
    pub const fn total_tokens(&self) -> u32 {
        self.prompt_tokens.saturating_add(self.completion_tokens)
    }

    #[must_use]
    pub const fn chat_usage(&self) -> ChatUsage {
        ChatUsage {
            prompt_tokens: self.prompt_tokens,
            completion_tokens: self.completion_tokens,
            total_tokens: self.total_tokens(),
            prompt_tokens_details: CachedTokens {
                cached_tokens: self.cached_tokens,
            },
            completion_tokens_details: ReasoningTokens {
                reasoning_tokens: self.reasoning_tokens,
            },
        }
    }

    #[must_use]
    pub const fn responses_usage(&self) -> ResponsesUsage {
        ResponsesUsage {
            input_tokens: self.prompt_tokens,
            input_tokens_details: CachedTokens {
                cached_tokens: self.cached_tokens,
            },
            output_tokens: self.completion_tokens,
            output_tokens_details: ReasoningTokens {
                reasoning_tokens: self.reasoning_tokens,
            },
            total_tokens: self.total_tokens(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct OpenAiChatWireOpts {
    pub stream: bool,
    pub stream_include_usage: bool,
}

#[derive(Clone, Debug, Default)]
pub struct ResponsesEcho {
    pub instructions: Option<String>,
    pub max_output_tokens: Option<u32>,
    pub temperature: Option<f32>,
    pub top_p: Option<f32>,
    pub tools: Vec<ToolEcho>,
    pub tool_choice: ToolChoiceEcho,
    pub text: TextConfig,
    pub reasoning_effort: Option<String>,
    pub user: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct ResponsesWireOpts {
    pub stream: bool,
    pub echo: ResponsesEcho,
}

#[derive(Clone, Debug)]
pub struct OpenAiChunkMeta {
    pub request_id: Uuid,
    pub model: String,
    pub created: i64,
    pub include_usage: bool,
}

impl OpenAiChunkMeta {
    #[must_use]
    pub fn new(request_id: Uuid, model: String) -> Self {
        Self {
            request_id,
            model,
            created: chrono::Utc::now().timestamp(),
            include_usage: false,
        }
    }

    #[must_use]
    pub fn including_usage(self, include_usage: bool) -> Self {
        Self {
            include_usage,
            ..self
        }
    }
}

#[derive(Clone, Debug)]
pub struct ResponsesSseMeta {
    pub response_id: Uuid,
    pub request_id: Uuid,
    pub model: String,
    pub created: i64,
    pub echo: Arc<ResponsesEcho>,
    sequence: Arc<AtomicU64>,
}

impl ResponsesSseMeta {
    #[must_use]
    pub fn new(
        response_id: Uuid,
        request_id: Uuid,
        model: String,
        echo: Arc<ResponsesEcho>,
    ) -> Self {
        Self {
            response_id,
            request_id,
            model,
            created: chrono::Utc::now().timestamp(),
            echo,
            sequence: Arc::new(AtomicU64::new(0)),
        }
    }

    #[must_use]
    pub fn id(&self) -> String {
        format!("resp_{}", self.response_id)
    }

    pub(crate) fn next_sequence(&self) -> u64 {
        self.sequence.fetch_add(1, Ordering::Relaxed)
    }
}

pub const SESSION_ID_HEADER: &str = "x-ellmgate-session-id";

pub(crate) fn openai_session_id(headers: &HeaderMap) -> Result<Uuid> {
    let Some(raw) = headers.get(SESSION_ID_HEADER) else {
        return Ok(Uuid::now_v7());
    };
    raw.to_str()
        .ok()
        .and_then(|value| Uuid::parse_str(value.trim()).ok())
        .ok_or_else(|| {
            GatewayError::BadRequest(BadRequestInfo::with_param(
                "invalid x-ellmgate-session-id header",
                SESSION_ID_HEADER,
            ))
        })
}

pub fn parse_chat_body(
    mode: WireMode,
    headers: &HeaderMap,
    raw: Value,
) -> Result<(ChatCompletionBody, WireMode, OpenAiChatWireOpts)> {
    match mode {
        WireMode::Native => Err(GatewayError::BadRequest(BadRequestInfo::new(
            "a native turn names its session in the path",
        ))),
        WireMode::OpenAi | WireMode::Responses => {
            let (body, wire_opts) = chat_request::parse_openai_chat(headers, raw)?;
            Ok((body, mode, wire_opts))
        }
    }
}

pub fn parse_native_turn(session_id: Uuid, raw: Value) -> Result<ChatCompletionBody> {
    serde_json::from_value::<ellmgate_gateway_api::TurnRequest>(raw)
        .map(|request| super::chat::turn_body(session_id, request))
        .map_err(|_| GatewayError::BadRequest(BadRequestInfo::new("invalid turn request body")))
}

pub(crate) struct OpenAiBodyBase {
    pub session_id: Uuid,
    pub model: String,
    pub messages: Vec<ClientMessage>,
}

pub(crate) fn openai_body(base: OpenAiBodyBase) -> ChatCompletionBody {
    let (provider_id, model) = split_provider_model(&base.model);
    ChatCompletionBody {
        session_id: base.session_id,
        model,
        provider_id,
        messages: base.messages,
        temperature: None,
        max_tokens: None,
        persona_id: None,
        persona_name: None,
        skill_names: Vec::new(),
        mcp_names: Vec::new(),
        declarative_plugin_names: Vec::new(),
        system_override: None,
        attachments: Vec::new(),
        pending_remote_image_urls: Vec::new(),
        tools: None,
        tool_choice: None,
        top_p: None,
        store: None,
        reasoning_effort: None,
        thinking_budget: None,
        response_format: None,
        stop: None,
        presence_penalty: None,
        frequency_penalty: None,
        seed: None,
        wire_user: None,
        tool_preferences: HashMap::new(),
        client_compaction: false,
        client_omitted_attachments: 0,
    }
}

pub(crate) fn split_provider_model(model: &str) -> (Option<String>, String) {
    let Some((provider, model_id)) = model.split_once('/') else {
        return (None, model.to_string());
    };
    if provider.is_empty() || model_id.is_empty() {
        return (None, model.to_string());
    }
    (Some(provider.to_string()), model_id.to_string())
}

mod request_fields;

mod chat_request;

mod openai_objects;
pub use openai_objects::*;

mod openai_wire;
pub use openai_wire::*;

mod responses_request;
pub use responses_request::*;

mod responses_object;
pub use responses_object::*;

mod responses_types;
pub use responses_types::*;

mod responses_wire;
pub use responses_wire::*;

#[cfg(test)]
mod compat_tests;

#[cfg(test)]
mod session_header_tests;

#[cfg(test)]
mod chat_request_tests;

#[cfg(test)]
mod responses_request_tests;

#[cfg(test)]
mod wire_shape_tests;
