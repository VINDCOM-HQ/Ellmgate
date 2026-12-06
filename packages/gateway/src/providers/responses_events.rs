use serde::Deserialize;

use super::upstream_error::{OpenAiErrorDetail, UpstreamError};

#[derive(Debug, Deserialize)]
pub(super) struct EventKind {
    #[serde(default, rename = "type")]
    pub kind: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct TextDelta {
    #[serde(default)]
    pub delta: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct TextDone {
    #[serde(default)]
    pub text: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct OutputItemEvent {
    #[serde(default)]
    pub output_index: u64,
    pub item: OutputItem,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum OutputItem {
    FunctionCall {
        #[serde(default)]
        call_id: String,
        #[serde(default)]
        name: String,
        #[serde(default)]
        arguments: String,
    },
    Message {
        #[serde(default)]
        content: Vec<MessagePart>,
    },
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum MessagePart {
    OutputText {
        #[serde(default)]
        text: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
pub(super) struct ArgumentsDelta {
    #[serde(default)]
    pub output_index: u64,
    #[serde(default)]
    pub delta: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ArgumentsDone {
    #[serde(default)]
    pub output_index: u64,
    #[serde(default)]
    pub arguments: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct ResponseUsage {
    #[serde(default)]
    pub input_tokens: u32,
    #[serde(default)]
    pub output_tokens: u32,
    #[serde(default)]
    pub output_tokens_details: Option<OutputTokensDetails>,
    #[serde(default)]
    pub input_tokens_details: Option<InputTokensDetails>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct OutputTokensDetails {
    #[serde(default)]
    pub reasoning_tokens: Option<u32>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct InputTokensDetails {
    #[serde(default)]
    pub cached_tokens: Option<u32>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct ResponseBody {
    #[serde(default)]
    pub usage: Option<ResponseUsage>,
    #[serde(default)]
    pub error: Option<OpenAiErrorDetail>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ResponseEvent {
    #[serde(default)]
    pub response: ResponseBody,
}

#[derive(Debug, Deserialize)]
pub(super) struct ErrorEvent {
    #[serde(default)]
    error: Option<OpenAiErrorDetail>,
    #[serde(flatten)]
    inline: OpenAiErrorDetail,
}

impl ErrorEvent {
    pub(super) fn reported(self) -> UpstreamError {
        UpstreamError::from(self.error.unwrap_or_else(|| self.inline.without_kind()))
    }
}

impl ResponseEvent {
    pub(super) fn reported(self) -> UpstreamError {
        UpstreamError::from(self.response.error.unwrap_or_default())
    }
}
