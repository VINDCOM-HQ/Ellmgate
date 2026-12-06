use std::collections::HashMap;

use base64::Engine as _;
use serde::Serialize;

use super::{Attachment, ChatMessage, ChatRequest, EmbeddingsRequest, MessageRole, ProviderError};

type JsonObject = serde_json::Map<String, serde_json::Value>;

#[derive(Debug, Serialize)]
pub(crate) struct InlineData<'a> {
    pub mime_type: &'a str,
    pub data: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FunctionCall<'a> {
    pub name: &'a str,
    pub args: JsonObject,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<&'a str>,
}

#[derive(Debug, Serialize)]
pub(crate) struct FunctionResponse<'a> {
    pub name: &'a str,
    pub response: JsonObject,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<&'a str>,
}

#[derive(Debug, Serialize)]
pub(crate) enum Part<'a> {
    #[serde(rename = "text")]
    Text(&'a str),
    #[serde(rename = "inline_data")]
    InlineData(InlineData<'a>),
    #[serde(rename = "functionCall")]
    FunctionCall(FunctionCall<'a>),
    #[serde(rename = "functionResponse")]
    FunctionResponse(FunctionResponse<'a>),
}

#[derive(Debug, Serialize)]
pub(crate) struct Content<'a> {
    pub role: &'static str,
    pub parts: Vec<Part<'a>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct SystemInstruction {
    pub parts: [SystemText; 1],
}

#[derive(Debug, Serialize)]
pub(crate) struct SystemText {
    pub text: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct FunctionDeclaration<'a> {
    pub name: &'a str,
    pub parameters: &'a serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GeminiTool<'a> {
    pub function_declarations: Vec<FunctionDeclaration<'a>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThinkingConfig {
    pub include_thoughts: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budget: Option<u32>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenerationConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_sequences: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_mime_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_config: Option<ThinkingConfig>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GeminiBody<'a> {
    pub contents: Vec<Content<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_instruction: Option<SystemInstruction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<[GeminiTool<'a>; 1]>,
    pub generation_config: GenerationConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safety_settings: Option<Vec<gateway_core::admin::GoogleSafetySetting>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbedText<'a> {
    pub text: &'a str,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbedContent<'a> {
    pub parts: [EmbedText<'a>; 1],
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmbedRequest<'a> {
    pub model: &'a str,
    pub content: EmbedContent<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_dimensionality: Option<u32>,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbedBatch<'a> {
    pub requests: Vec<EmbedRequest<'a>>,
}

pub(crate) fn embed_batch<'a>(req: &'a EmbeddingsRequest, model_path: &'a str) -> EmbedBatch<'a> {
    EmbedBatch {
        requests: req
            .input
            .iter()
            .map(|text| EmbedRequest {
                model: model_path,
                content: EmbedContent {
                    parts: [EmbedText { text }],
                },
                output_dimensionality: req.dimensions,
            })
            .collect(),
    }
}

pub(crate) fn system_instruction(text: String) -> SystemInstruction {
    SystemInstruction {
        parts: [SystemText { text }],
    }
}

pub(crate) fn tools(req: &ChatRequest) -> Option<[GeminiTool<'_>; 1]> {
    req.tools
        .as_deref()
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            [GeminiTool {
                function_declarations: tools
                    .iter()
                    .map(|tool| FunctionDeclaration {
                        name: &tool.function.name,
                        parameters: &tool.function.parameters,
                        description: tool.function.description.as_deref(),
                    })
                    .collect(),
            }]
        })
}

fn tool_result(content: &str) -> JsonObject {
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(serde_json::Value::Object(object)) => object,
        _ => std::iter::once((
            String::from("result"),
            serde_json::Value::String(content.to_string()),
        ))
        .collect(),
    }
}

pub(crate) fn content<'a>(
    m: &'a ChatMessage,
    id_to_name: &HashMap<&'a str, &'a str>,
    attach_here: bool,
    attachments: &'a [Attachment],
) -> Result<Content<'a>, ProviderError> {
    if m.role == MessageRole::Tool {
        let id = m.tool_call_id.as_deref().unwrap_or_default();
        return Ok(Content {
            role: "user",
            parts: vec![Part::FunctionResponse(FunctionResponse {
                name: id_to_name.get(id).copied().unwrap_or(""),
                response: tool_result(&m.content),
                id: (!id.is_empty()).then_some(id),
            })],
        });
    }
    if m.role == MessageRole::Assistant
        && let Some(calls) = m.tool_calls.as_deref()
        && !calls.is_empty()
    {
        let text = (!m.content.is_empty()).then_some(Part::Text(&m.content));
        let calls = calls
            .iter()
            .map(|call| {
                super::tool_call_input(&call.function.arguments).map(|args| {
                    Part::FunctionCall(FunctionCall {
                        name: &call.function.name,
                        args,
                        id: (!call.id.is_empty()).then_some(call.id.as_str()),
                    })
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        return Ok(Content {
            role: "model",
            parts: text.into_iter().chain(calls).collect(),
        });
    }
    let role = if m.role == MessageRole::User {
        "user"
    } else {
        "model"
    };
    let b64 = base64::engine::general_purpose::STANDARD;
    let text = (!m.content.is_empty()).then_some(Part::Text(&m.content));
    let inline = attachments
        .iter()
        .filter(|_| attach_here)
        .map(|attachment| {
            Part::InlineData(InlineData {
                mime_type: &attachment.mime_type,
                data: b64.encode(&attachment.data),
            })
        });
    let parts: Vec<Part<'a>> = text.into_iter().chain(inline).collect();
    Ok(Content {
        role,
        parts: if parts.is_empty() {
            vec![Part::Text("")]
        } else {
            parts
        },
    })
}
