use uuid::Uuid;

use super::responses_types::{
    EmptyObject, IncompleteDetails, OutputItem, OutputTextPart, ReasoningEcho, ResponseError,
    ResponseObject,
};
use super::{ResponsesSseMeta, WireUsage};
use crate::providers::ToolCall;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResponseStatus {
    InProgress,
    Completed,
    Incomplete(&'static str),
    Failed,
}

impl ResponseStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
            Self::Incomplete(_) => "incomplete",
            Self::Failed => "failed",
        }
    }

    #[must_use]
    pub const fn item_status(self) -> &'static str {
        match self {
            Self::Incomplete(_) => "incomplete",
            Self::InProgress => "in_progress",
            Self::Completed | Self::Failed => "completed",
        }
    }

    #[must_use]
    pub fn for_finish(finish_reason: &str, has_tool_calls: bool) -> Self {
        if has_tool_calls {
            return Self::Completed;
        }
        match finish_reason {
            "length" | "max_tokens" => Self::Incomplete("max_output_tokens"),
            "content_filter" => Self::Incomplete("content_filter"),
            _ => Self::Completed,
        }
    }
}

pub struct ResponseRender<'a> {
    pub status: ResponseStatus,
    pub output: Vec<OutputItem>,
    pub usage: Option<&'a WireUsage>,
    pub error: Option<ResponseError>,
}

impl ResponseRender<'_> {
    #[must_use]
    pub fn in_progress() -> Self {
        Self {
            status: ResponseStatus::InProgress,
            output: Vec::new(),
            usage: None,
            error: None,
        }
    }

    #[must_use]
    pub fn failed(error: ResponseError) -> Self {
        Self {
            status: ResponseStatus::Failed,
            output: Vec::new(),
            usage: None,
            error: Some(error),
        }
    }
}

fn echo_number(value: Option<f32>) -> Option<f64> {
    value.map(|n| (f64::from(n) * 1_000_000.0).round() / 1_000_000.0)
}

#[must_use]
pub fn response_object(meta: &ResponsesSseMeta, render: ResponseRender<'_>) -> ResponseObject {
    let echo = &meta.echo;
    ResponseObject {
        id: meta.id(),
        object: "response",
        created_at: meta.created,
        completed_at: (render.status == ResponseStatus::Completed)
            .then(|| chrono::Utc::now().timestamp()),
        status: render.status.as_str(),
        error: render.error,
        incomplete_details: match render.status {
            ResponseStatus::Incomplete(reason) => Some(IncompleteDetails { reason }),
            _ => None,
        },
        instructions: echo.instructions.clone(),
        max_output_tokens: echo.max_output_tokens,
        metadata: EmptyObject,
        model: meta.model.clone(),
        output: render.output,
        parallel_tool_calls: true,
        previous_response_id: None,
        reasoning: ReasoningEcho {
            effort: echo.reasoning_effort.clone(),
            summary: None,
        },
        store: false,
        temperature: echo_number(echo.temperature),
        text: echo.text.clone(),
        tool_choice: echo.tool_choice.clone(),
        tools: echo.tools.clone(),
        top_p: echo_number(echo.top_p),
        truncation: "disabled",
        usage: render.usage.map(WireUsage::responses_usage),
        user: echo.user.clone(),
    }
}

#[must_use]
pub fn message_item(item_id: &str, text: &str, status: &'static str) -> OutputItem {
    OutputItem::Message {
        id: item_id.to_string(),
        role: "assistant",
        status,
        content: vec![output_text_part(text)],
    }
}

#[must_use]
pub fn output_text_part(text: &str) -> OutputTextPart {
    OutputTextPart::of(text)
}

#[must_use]
pub fn function_call_item(
    item_id: &str,
    call_id: &str,
    name: &str,
    arguments: &str,
    status: &'static str,
) -> OutputItem {
    OutputItem::FunctionCall {
        id: item_id.to_string(),
        status,
        call_id: call_id.to_string(),
        name: name.to_string(),
        arguments: arguments.to_string(),
    }
}

#[must_use]
pub fn openai_responses_json(
    meta: &ResponsesSseMeta,
    text: &str,
    tool_calls: &[ToolCall],
    finish_reason: &str,
    usage: &WireUsage,
) -> ResponseObject {
    let status = ResponseStatus::for_finish(finish_reason, !tool_calls.is_empty());
    let message = (!text.is_empty()).then(|| {
        message_item(
            &format!("msg_{}", Uuid::now_v7()),
            text,
            status.item_status(),
        )
    });
    let calls = tool_calls.iter().map(|call| {
        function_call_item(
            &format!("fc_{}", Uuid::now_v7()),
            &call.id,
            &call.function.name,
            &call.function.arguments,
            "completed",
        )
    });
    let output = message.into_iter().chain(calls).collect();
    response_object(
        meta,
        ResponseRender {
            status,
            output,
            usage: Some(usage),
            error: None,
        },
    )
}
