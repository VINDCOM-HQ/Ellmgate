use base64::Engine as _;
use serde::Serialize;

use super::{AttachmentKind, ChatMessage, ChatRequest, MessageRole};
use gateway_core::request_options::{ResponseFormat, ToolChoice};

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ContentItem<'a> {
    InputText { text: &'a str },
    OutputText { text: &'a str },
    InputImage { image_url: String },
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum InputItem<'a> {
    Message {
        role: &'static str,
        content: Vec<ContentItem<'a>>,
    },
    FunctionCall {
        call_id: &'a str,
        name: &'a str,
        arguments: &'a str,
    },
    FunctionCallOutput {
        call_id: &'a str,
        output: &'a str,
    },
}

#[derive(Debug, Serialize)]
pub(crate) struct Reasoning {
    pub effort: &'static str,
    pub summary: &'static str,
}

#[derive(Debug, Serialize)]
pub(crate) struct ResponsesTool<'a> {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub name: &'a str,
    pub parameters: &'a serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum ResponsesToolChoice<'a> {
    Mode(gateway_core::request_options::ToolChoiceMode),
    Function {
        #[serde(rename = "type")]
        kind: &'static str,
        name: &'a str,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ResponsesFormat<'a> {
    Text,
    JsonObject,
    JsonSchema {
        name: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        schema: Option<&'a serde_json::Map<String, serde_json::Value>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        strict: Option<bool>,
    },
}

#[derive(Debug, Serialize)]
pub(crate) struct ResponsesText<'a> {
    pub format: ResponsesFormat<'a>,
}

pub(crate) fn text_format(format: &ResponseFormat) -> ResponsesText<'_> {
    let format = match format {
        ResponseFormat::Text {} => ResponsesFormat::Text,
        ResponseFormat::JsonObject {} => ResponsesFormat::JsonObject,
        ResponseFormat::JsonSchema { json_schema } => ResponsesFormat::JsonSchema {
            name: &json_schema.name,
            description: json_schema.description.as_deref(),
            schema: json_schema.schema.as_ref(),
            strict: json_schema.strict,
        },
    };
    ResponsesText { format }
}

#[derive(Debug, Serialize)]
pub(crate) struct ResponsesBody<'a> {
    pub model: &'a str,
    pub input: Vec<InputItem<'a>>,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<Reasoning>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    pub store: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<ResponsesTool<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<ResponsesToolChoice<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<ResponsesText<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<&'static str>,
}

pub(crate) fn tool_choice(choice: &ToolChoice) -> ResponsesToolChoice<'_> {
    match choice {
        ToolChoice::Function(named) => ResponsesToolChoice::Function {
            kind: "function",
            name: &named.function.name,
        },
        ToolChoice::Mode(mode) => ResponsesToolChoice::Mode(*mode),
    }
}

pub(crate) fn tools(req: &ChatRequest) -> Option<Vec<ResponsesTool<'_>>> {
    req.tools
        .as_deref()
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            tools
                .iter()
                .map(|tool| ResponsesTool {
                    kind: "function",
                    name: &tool.function.name,
                    parameters: &tool.function.parameters,
                    description: tool.function.description.as_deref(),
                })
                .collect()
        })
}

pub(crate) fn input_items<'a>(m: &'a ChatMessage, attach_here: bool) -> Vec<InputItem<'a>> {
    match m.role {
        MessageRole::Tool => vec![InputItem::FunctionCallOutput {
            call_id: m.tool_call_id.as_deref().unwrap_or_default(),
            output: &m.content,
        }],
        MessageRole::Assistant => {
            let text = (!m.content.is_empty()).then(|| InputItem::Message {
                role: "assistant",
                content: vec![ContentItem::OutputText { text: &m.content }],
            });
            let calls = m
                .tool_calls
                .as_deref()
                .unwrap_or_default()
                .iter()
                .map(|call| InputItem::FunctionCall {
                    call_id: &call.id,
                    name: &call.function.name,
                    arguments: &call.function.arguments,
                });
            text.into_iter().chain(calls).collect()
        }
        MessageRole::System => vec![InputItem::Message {
            role: "system",
            content: vec![ContentItem::InputText { text: &m.content }],
        }],
        MessageRole::User => {
            let b64 = base64::engine::general_purpose::STANDARD;
            let images = m
                .attachments
                .iter()
                .filter(|attachment| attach_here && attachment.kind == AttachmentKind::Image)
                .map(|attachment| ContentItem::InputImage {
                    image_url: format!(
                        "data:{};base64,{}",
                        attachment.mime_type,
                        b64.encode(&attachment.data)
                    ),
                });
            vec![InputItem::Message {
                role: "user",
                content: std::iter::once(ContentItem::InputText { text: &m.content })
                    .chain(images)
                    .collect(),
            }]
        }
    }
}
