use serde::Serialize;

use super::openai_body::{OpenAiTool, chat_tools};
use super::{ChatMessage, ChatRequest, EmbeddingsRequest, MessageRole, ProviderExtras, ToolCall};

#[derive(Debug, Serialize)]
pub(crate) struct CohereMessage<'a> {
    pub role: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<&'a [ToolCall]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<&'a str>,
}

#[derive(Debug, Serialize)]
pub(crate) struct CohereChatBody<'a> {
    pub model: &'a str,
    pub messages: Vec<CohereMessage<'a>>,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub k: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_sequences: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frequency_penalty: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safety_mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<OpenAiTool<'a>>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct CohereEmbedBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<&'a str>,
    pub texts: &'a [String],
    pub input_type: &'static str,
    pub embedding_types: [&'static str; 1],
}

pub(crate) fn embed_body<'a>(model: Option<&'a str>, input: &'a [String]) -> CohereEmbedBody<'a> {
    CohereEmbedBody {
        model,
        texts: input,
        input_type: "search_document",
        embedding_types: ["float"],
    }
}

pub(crate) fn embeddings_body(req: &EmbeddingsRequest) -> CohereEmbedBody<'_> {
    embed_body(Some(&req.model), &req.input)
}

fn message(m: &ChatMessage) -> CohereMessage<'_> {
    if m.role == MessageRole::Tool {
        return CohereMessage {
            role: "tool",
            content: Some(&m.content),
            tool_calls: None,
            tool_call_id: Some(m.tool_call_id.as_deref().unwrap_or_default()),
        };
    }
    if m.role == MessageRole::Assistant
        && let Some(calls) = m.tool_calls.as_deref()
        && !calls.is_empty()
    {
        return CohereMessage {
            role: "assistant",
            content: (!m.content.is_empty()).then_some(m.content.as_str()),
            tool_calls: Some(calls),
            tool_call_id: None,
        };
    }
    CohereMessage {
        role: m.role.as_str(),
        content: Some(&m.content),
        tool_calls: None,
        tool_call_id: None,
    }
}

pub(crate) fn chat_body_tuned<'a>(
    req: &'a ChatRequest,
    extras: &ProviderExtras,
) -> CohereChatBody<'a> {
    CohereChatBody {
        model: &req.model,
        messages: req.messages.iter().map(message).collect(),
        stream: true,
        temperature: req.temperature,
        max_tokens: req.max_tokens,
        p: req.top_p,
        k: extras.top_k,
        stop_sequences: req
            .stop
            .as_ref()
            .map(gateway_core::request_options::StopSequences::sequences)
            .filter(|sequences| !sequences.is_empty()),
        seed: req.seed,
        frequency_penalty: req.frequency_penalty,
        presence_penalty: req.presence_penalty,
        safety_mode: extras.safety_mode.map(|mode| mode.as_str()),
        tools: chat_tools(req),
    }
}
