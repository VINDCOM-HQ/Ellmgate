use base64::Engine as _;
use serde::Serialize;

use super::{AttachmentKind, ChatMessage, ChatRequest, EmbeddingsRequest, MessageRole, ToolCall};
use gateway_core::request_options::{ResponseFormat, StopSequences, ToolChoice};

#[derive(Debug, Serialize)]
pub(crate) struct StreamOptions {
    pub include_usage: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct ImageUrl {
    pub url: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ContentPart<'a> {
    Text { text: &'a str },
    ImageUrl { image_url: ImageUrl },
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum MessageContent<'a> {
    Text(&'a str),
    Parts(Vec<ContentPart<'a>>),
}

#[derive(Debug, Serialize)]
pub(crate) struct OpenAiMessage<'a> {
    pub role: &'a str,
    pub content: Option<MessageContent<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<&'a [ToolCall]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<&'a str>,
}

#[derive(Debug, Serialize)]
pub(crate) struct OpenAiFunction<'a> {
    pub name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<&'a str>,
    pub parameters: &'a serde_json::Value,
}

#[derive(Debug, Serialize)]
pub(crate) struct OpenAiTool<'a> {
    #[serde(rename = "type")]
    pub kind: &'a str,
    pub function: OpenAiFunction<'a>,
}

#[derive(Debug, Serialize)]
pub(crate) struct OpenAiChatBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<&'a str>,
    pub messages: Vec<OpenAiMessage<'a>>,
    pub stream: bool,
    pub stream_options: StreamOptions,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_completion_tokens: Option<u32>,
    pub store: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_format: Option<&'a ResponseFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop: Option<&'a StopSequences>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frequency_penalty: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<OpenAiTool<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<&'a ToolChoice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safe_prompt: Option<bool>,
}

#[derive(Debug, Serialize)]
pub(crate) struct OpenAiEmbeddingsBody<'a> {
    pub input: &'a [String],
    pub encoding_format: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<u32>,
}

pub(crate) fn embeddings_body<'a>(
    req: &'a EmbeddingsRequest,
    include_model_as: &'a str,
) -> OpenAiEmbeddingsBody<'a> {
    OpenAiEmbeddingsBody {
        input: &req.input,
        encoding_format: "float",
        model: (!include_model_as.is_empty()).then_some(include_model_as),
        dimensions: req.dimensions,
    }
}

fn image_parts<'a>(attachments: &'a [super::Attachment]) -> impl Iterator<Item = ContentPart<'a>> {
    let b64 = base64::engine::general_purpose::STANDARD;
    attachments
        .iter()
        .filter(|attachment| attachment.kind == AttachmentKind::Image)
        .map(move |attachment| ContentPart::ImageUrl {
            image_url: ImageUrl {
                url: format!(
                    "data:{};base64,{}",
                    attachment.mime_type,
                    b64.encode(&attachment.data)
                ),
            },
        })
}

pub(crate) fn chat_message<'a>(
    message: &'a ChatMessage,
    attach_here: bool,
    attachments: &'a [super::Attachment],
) -> OpenAiMessage<'a> {
    if message.role == MessageRole::Tool {
        return OpenAiMessage {
            role: "tool",
            content: Some(MessageContent::Text(&message.content)),
            tool_calls: None,
            tool_call_id: Some(message.tool_call_id.as_deref().unwrap_or_default()),
        };
    }
    if message.role == MessageRole::Assistant
        && let Some(calls) = message.tool_calls.as_deref()
        && !calls.is_empty()
    {
        return OpenAiMessage {
            role: "assistant",
            content: (!message.content.is_empty())
                .then_some(MessageContent::Text(&message.content)),
            tool_calls: Some(calls),
            tool_call_id: None,
        };
    }
    let content = if attach_here {
        MessageContent::Parts(
            std::iter::once(ContentPart::Text {
                text: &message.content,
            })
            .chain(image_parts(attachments))
            .collect(),
        )
    } else {
        MessageContent::Text(&message.content)
    };
    OpenAiMessage {
        role: message.role.as_str(),
        content: Some(content),
        tool_calls: None,
        tool_call_id: None,
    }
}

pub(crate) fn chat_tools(req: &ChatRequest) -> Option<Vec<OpenAiTool<'_>>> {
    req.tools
        .as_deref()
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            tools
                .iter()
                .map(|tool| OpenAiTool {
                    kind: &tool.r#type,
                    function: OpenAiFunction {
                        name: &tool.function.name,
                        description: tool.function.description.as_deref(),
                        parameters: &tool.function.parameters,
                    },
                })
                .collect()
        })
}
