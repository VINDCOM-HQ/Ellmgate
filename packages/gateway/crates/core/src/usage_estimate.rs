use crate::providers::{AttachmentKind, ChatRequest, ToolCall};

pub const ESTIMATE_CHARS_PER_TOKEN: usize = 4;
pub const ESTIMATE_TOKENS_PER_IMAGE: u32 = 1_000;
pub const ESTIMATE_TOKENS_PER_PDF: u32 = 1_500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EstimatedUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
}

#[must_use]
pub fn tokens_for_chars(chars: usize) -> u32 {
    u32::try_from(chars.div_ceil(ESTIMATE_CHARS_PER_TOKEN)).unwrap_or(u32::MAX)
}

#[must_use]
pub fn prompt_chars(request: &ChatRequest) -> usize {
    let message_chars: usize = request
        .messages
        .iter()
        .map(|message| {
            message.content.chars().count()
                + message
                    .tool_calls
                    .as_ref()
                    .map(|calls| tool_call_chars(calls))
                    .unwrap_or(0)
        })
        .sum();
    let tool_chars = request
        .tools
        .as_ref()
        .and_then(|tools| serde_json::to_string(tools).ok())
        .map(|serialised| serialised.chars().count())
        .unwrap_or(0);
    message_chars + tool_chars
}

#[must_use]
pub fn attachment_tokens(request: &ChatRequest) -> u32 {
    request
        .attachments()
        .map(|attachment| match attachment.kind {
            AttachmentKind::Image => ESTIMATE_TOKENS_PER_IMAGE,
            AttachmentKind::Pdf => ESTIMATE_TOKENS_PER_PDF,
        })
        .fold(0u32, u32::saturating_add)
}

#[must_use]
pub fn tool_call_chars(calls: &[ToolCall]) -> usize {
    calls
        .iter()
        .map(|call| call.function.name.chars().count() + call.function.arguments.chars().count())
        .sum()
}

#[must_use]
pub fn needs_estimate(usage_reported: bool) -> bool {
    !usage_reported
}

#[must_use]
pub fn estimate_unreported_usage(
    usage_reported: bool,
    request: &ChatRequest,
    received_completion_chars: usize,
) -> Option<EstimatedUsage> {
    if !needs_estimate(usage_reported) {
        return None;
    }
    Some(EstimatedUsage {
        prompt_tokens: tokens_for_chars(prompt_chars(request))
            .saturating_add(attachment_tokens(request))
            .max(1),
        completion_tokens: tokens_for_chars(received_completion_chars),
    })
}

#[cfg(test)]
#[path = "usage_estimate_tests.rs"]
mod tests;
