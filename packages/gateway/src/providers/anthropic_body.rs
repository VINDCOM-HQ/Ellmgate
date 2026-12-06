use base64::Engine as _;
use serde::Serialize;

use super::{Attachment, AttachmentKind, ChatMessage, ChatRequest, MessageRole, ProviderError};
use gateway_core::request_options::{ToolChoice, ToolChoiceMode};

#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct CacheControl {
    #[serde(rename = "type")]
    pub kind: &'static str,
}

const EPHEMERAL: CacheControl = CacheControl { kind: "ephemeral" };

#[derive(Debug, Serialize)]
pub(crate) struct Base64Source<'a> {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub media_type: &'a str,
    pub data: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ContentBlock<'a> {
    Text {
        text: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_control: Option<CacheControl>,
    },
    Image {
        source: Base64Source<'a>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_control: Option<CacheControl>,
    },
    Document {
        source: Base64Source<'a>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_control: Option<CacheControl>,
    },
    ToolUse {
        id: &'a str,
        name: &'a str,
        input: serde_json::Map<String, serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_control: Option<CacheControl>,
    },
    ToolResult {
        tool_use_id: &'a str,
        content: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_control: Option<CacheControl>,
    },
}

impl ContentBlock<'_> {
    fn cache(&mut self) {
        let slot = match self {
            Self::Text { cache_control, .. }
            | Self::Image { cache_control, .. }
            | Self::Document { cache_control, .. }
            | Self::ToolUse { cache_control, .. }
            | Self::ToolResult { cache_control, .. } => cache_control,
        };
        *slot = Some(EPHEMERAL);
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum MessageContent<'a> {
    Text(&'a str),
    Blocks(Vec<ContentBlock<'a>>),
}

#[derive(Debug, Serialize)]
pub(crate) struct AnthropicMessage<'a> {
    pub role: &'static str,
    pub content: MessageContent<'a>,
}

impl AnthropicMessage<'_> {
    fn cache_last_block(&mut self) {
        match &mut self.content {
            MessageContent::Text(text) => {
                let mut block = ContentBlock::Text {
                    text,
                    cache_control: None,
                };
                block.cache();
                self.content = MessageContent::Blocks(vec![block]);
            }
            MessageContent::Blocks(blocks) => {
                if let Some(last) = blocks.last_mut() {
                    last.cache();
                }
            }
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct SystemBlock {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
    pub cache_control: CacheControl,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum Thinking {
    Adaptive { display: &'static str },
    Enabled { budget_tokens: u32 },
}

#[derive(Debug, Serialize)]
pub(crate) struct AnthropicTool<'a> {
    pub name: &'a str,
    pub input_schema: &'a serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum AnthropicToolChoice<'a> {
    Auto,
    Any,
    Tool { name: &'a str },
}

#[derive(Debug, Serialize)]
pub(crate) struct AnthropicBody<'a> {
    pub model: &'a str,
    pub messages: Vec<AnthropicMessage<'a>>,
    pub max_tokens: u32,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system: Option<[SystemBlock; 1]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<Thinking>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_sequences: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<AnthropicTool<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<AnthropicToolChoice<'a>>,
}

pub(crate) fn system_block(text: String) -> [SystemBlock; 1] {
    [SystemBlock {
        kind: "text",
        text,
        cache_control: EPHEMERAL,
    }]
}

pub(crate) fn tool_choice(choice: Option<&ToolChoice>) -> Option<AnthropicToolChoice<'_>> {
    match choice? {
        ToolChoice::Mode(ToolChoiceMode::Auto) => Some(AnthropicToolChoice::Auto),
        ToolChoice::Mode(ToolChoiceMode::Required) => Some(AnthropicToolChoice::Any),
        ToolChoice::Mode(ToolChoiceMode::None) => None,
        ToolChoice::Function(named) => Some(AnthropicToolChoice::Tool {
            name: &named.function.name,
        }),
    }
}

pub(crate) fn tools(req: &ChatRequest) -> Option<Vec<AnthropicTool<'_>>> {
    req.tools
        .as_deref()
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            tools
                .iter()
                .map(|tool| AnthropicTool {
                    name: &tool.function.name,
                    input_schema: &tool.function.parameters,
                    description: tool.function.description.as_deref(),
                })
                .collect()
        })
}

fn attachment_block(attachment: &Attachment) -> ContentBlock<'_> {
    let data = base64::engine::general_purpose::STANDARD.encode(&attachment.data);
    match attachment.kind {
        AttachmentKind::Image => ContentBlock::Image {
            source: Base64Source {
                kind: "base64",
                media_type: &attachment.mime_type,
                data,
            },
            cache_control: None,
        },
        AttachmentKind::Pdf => ContentBlock::Document {
            source: Base64Source {
                kind: "base64",
                media_type: "application/pdf",
                data,
            },
            cache_control: None,
        },
    }
}

pub(crate) fn message<'a>(
    m: &'a ChatMessage,
    attach_here: bool,
    attachments: &'a [Attachment],
) -> Result<AnthropicMessage<'a>, ProviderError> {
    if m.role == MessageRole::Tool {
        return Ok(AnthropicMessage {
            role: "user",
            content: MessageContent::Blocks(vec![ContentBlock::ToolResult {
                tool_use_id: m.tool_call_id.as_deref().unwrap_or_default(),
                content: &m.content,
                cache_control: None,
            }]),
        });
    }
    if m.role == MessageRole::Assistant
        && let Some(calls) = m.tool_calls.as_deref()
        && !calls.is_empty()
    {
        let text = (!m.content.is_empty()).then_some(ContentBlock::Text {
            text: &m.content,
            cache_control: None,
        });
        let uses = calls
            .iter()
            .map(|call| {
                super::tool_call_input(&call.function.arguments).map(|input| {
                    ContentBlock::ToolUse {
                        id: &call.id,
                        name: &call.function.name,
                        input,
                        cache_control: None,
                    }
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        return Ok(AnthropicMessage {
            role: "assistant",
            content: MessageContent::Blocks(text.into_iter().chain(uses).collect()),
        });
    }
    let role = if m.role == MessageRole::User {
        "user"
    } else {
        "assistant"
    };
    let content = if attach_here {
        MessageContent::Blocks(
            std::iter::once(ContentBlock::Text {
                text: &m.content,
                cache_control: None,
            })
            .chain(attachments.iter().map(attachment_block))
            .collect(),
        )
    } else {
        MessageContent::Text(&m.content)
    };
    Ok(AnthropicMessage { role, content })
}

pub(crate) fn cache_recent(messages: &mut [AnthropicMessage<'_>]) {
    let n = messages.len();
    for message in messages.iter_mut().skip(n.saturating_sub(2)) {
        message.cache_last_block();
    }
}
