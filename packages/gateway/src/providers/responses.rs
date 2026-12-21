use std::collections::BTreeMap;

use futures::stream::{BoxStream, StreamExt};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::warn;

use super::openai::is_o_series;
use super::responses_events::{
    ArgumentsDelta, ArgumentsDone, ErrorEvent, EventKind, MessagePart, OutputItem, OutputItemEvent,
    ResponseEvent, ResponseUsage, TextDelta, TextDone,
};
use super::upstream_error::{UpstreamError, reported_failure};
use super::upstream_sse::upstream_events;
use super::{ChatEvent, ChatRequest, ProviderError, ProviderExtras};

const RATE_LIMIT_EXCEEDED: &str = "rate_limit_exceeded";

fn parsed<T: DeserializeOwned>(data: &str) -> Option<T> {
    serde_json::from_str(data).ok()
}

fn model_is_responses_only(id: &str) -> bool {
    if id.contains("codex") || id.contains("computer-use") {
        return true;
    }
    let is_openai_native = id.starts_with("gpt-") || is_o_series(id);
    is_openai_native && (id.ends_with("-pro") || id.ends_with("-deep-research"))
}

fn leading_number(text: &str) -> Option<u32> {
    let digits: String = text.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

fn tools_need_responses_family(id: &str) -> bool {
    if id.contains("codex")
        || id.contains("computer-use")
        || id.ends_with("-pro")
        || id.ends_with("-deep-research")
    {
        return false;
    }
    let Some(rest) = id.strip_prefix("gpt-") else {
        return false;
    };
    match leading_number(rest) {
        Some(5) => rest
            .strip_prefix("5.")
            .and_then(leading_number)
            .is_some_and(|point| point >= 4),
        Some(generation) => generation >= 6,
        None => false,
    }
}

pub fn requires_responses_api(req: &ChatRequest) -> bool {
    let id = req.model.to_ascii_lowercase();
    if model_is_responses_only(&id) {
        return true;
    }
    let has_tools = req.tools.as_ref().is_some_and(|tools| !tools.is_empty());
    has_tools && tools_need_responses_family(&id)
}

pub fn build_responses_body(req: &ChatRequest, model: &str) -> Value {
    build_responses_body_tuned(req, model, &ProviderExtras::default())
}

pub fn build_responses_body_tuned(
    req: &ChatRequest,
    model: &str,
    extras: &ProviderExtras,
) -> Value {
    use super::responses_body::{
        Reasoning, ResponsesBody, input_items, text_format, tool_choice, tools,
    };
    let tools = tools(req);
    let tool_choice = tools
        .as_ref()
        .and(req.tool_choice.as_ref())
        .map(tool_choice);
    let body = ResponsesBody {
        model,
        input: req
            .messages
            .iter()
            .flat_map(|m| input_items(m, !m.attachments.is_empty()))
            .collect(),
        stream: true,
        reasoning: (requires_responses_api(req) || req.reasoning_effort.is_some()).then(|| {
            Reasoning {
                effort: req
                    .reasoning_effort
                    .map_or("medium", |effort| effort.as_str()),
                summary: "auto",
            }
        }),
        max_output_tokens: req.max_tokens,
        store: req.store.unwrap_or(false),
        tools,
        tool_choice,
        text: req.response_format.as_ref().map(text_format),
        service_tier: extras.service_tier.map(|tier| tier.as_str()),
    };
    serde_json::to_value(body).unwrap_or(Value::Null)
}

fn classify_mid_stream_error(provider: &'static str, reported: &UpstreamError) -> ProviderError {
    if reported.code() == Some(RATE_LIMIT_EXCEEDED) && !reported.signals_context_overflow() {
        warn!(
            provider,
            error_code = RATE_LIMIT_EXCEEDED,
            "upstream provider rate limited the stream"
        );
        return ProviderError::RateLimited(reported.suggested_retry());
    }
    reported_failure(provider, reported)
}

pub fn spawn_responses_stream(
    response: reqwest::Response,
    tag: &'static str,
) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
    let mut upstream = upstream_events(response)?;
    let (tx, rx) = mpsc::channel::<Result<ChatEvent, ProviderError>>(16);
    tokio::spawn(async move {
        let mut state = ResponsesStreamState::default();
        while let Some(frame) = upstream.next().await {
            let frame = match frame {
                Ok(f) => f,
                Err(e) => {
                    warn!(error = %e, provider = tag, "responses sse frame error");
                    let _ = tx.send(Err(e)).await;
                    return;
                }
            };
            let data = frame.data.trim();
            if data.is_empty() {
                continue;
            }
            for evt in state.handle(data, tag) {
                let failed = evt.is_err();
                if tx.send(evt).await.is_err() || failed {
                    return;
                }
            }
            if state.terminated {
                break;
            }
        }
        if !state.saw_output {
            warn!(
                provider = tag,
                finish_reason = state.finish_reason.as_deref().unwrap_or("stop"),
                output_tokens = state.output_tokens,
                reasoning_tokens = state.reasoning_tokens,
                unknown_events = ?state.unknown_events,
                "responses stream produced no assistant output"
            );
            let notice = empty_output_notice(state.finish_reason.as_deref());
            if tx.send(Ok(ChatEvent::Delta(notice))).await.is_err() {
                return;
            }
        }
        for evt in state.finalize() {
            if tx.send(evt).await.is_err() {
                return;
            }
        }
    });
    Ok(ReceiverStream::new(rx).boxed())
}

fn empty_output_notice(finish_reason: Option<&str>) -> String {
    match finish_reason {
        Some("length") => "The response was cut off before any text was produced: the model spent its \
             entire output budget on reasoning. Increase the model's max output tokens (or lower the \
             reasoning effort) and try again."
            .to_string(),
        Some("content_filter") => {
            "The response was blocked by the provider's content filter before any text was produced."
                .to_string()
        }
        _ => "The model returned no content for this turn. Try rephrasing or sending the request again."
            .to_string(),
    }
}

#[derive(Default)]
struct ToolAccum {
    complete: bool,
    item_done: bool,
    call_id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
pub struct ResponsesStreamState {
    tool_calls: BTreeMap<u64, ToolAccum>,
    limits: crate::client_tools::Limits,
    finish_reason: Option<String>,
    usage_emitted: bool,
    flushed: bool,
    pub terminated: bool,
    saw_output: bool,
    text_emitted: bool,
    output_tokens: u32,
    reasoning_tokens: u32,
    unknown_events: BTreeMap<String, u32>,
}

impl ResponsesStreamState {
    pub fn handle(
        &mut self,
        data: &str,
        tag: &'static str,
    ) -> Vec<Result<ChatEvent, ProviderError>> {
        let Ok(EventKind { kind }) = serde_json::from_str::<EventKind>(data) else {
            return vec![Err(crate::client_tools::invalid_call())];
        };
        tracing::debug!(provider = tag, event = %kind, "responses sse event");
        match kind.as_str() {
            "response.output_text.delta" => self.text_delta(data),
            "response.output_text.done" => self.text_done(data),
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                parsed::<TextDelta>(data)
                    .and_then(|event| event.delta)
                    .filter(|delta| !delta.is_empty())
                    .map(|thinking| vec![Ok(ChatEvent::Reasoning { thinking })])
                    .unwrap_or_default()
            }
            "response.output_item.added" => self.item_added(data),
            "response.function_call_arguments.delta" => self.arguments_delta(data),
            "response.function_call_arguments.done" => {
                let Some(ArgumentsDone {
                    output_index,
                    arguments: Some(arguments),
                }) = parsed::<ArgumentsDone>(data)
                else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                let Some(acc) = self.tool_calls.get_mut(&output_index) else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                if acc.complete
                    || arguments.len() > crate::client_tools::MAX_ARGUMENTS
                    || (!acc.arguments.is_empty() && acc.arguments != arguments)
                    || !self
                        .limits
                        .charge(arguments.len().saturating_sub(acc.arguments.len()))
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                acc.arguments = arguments;
                acc.complete = true;
                Vec::new()
            }
            "response.output_item.done" => self.item_done(data),
            "response.completed" | "response.incomplete" => {
                let Some(event) = parsed::<ResponseEvent>(data) else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                if !self.tool_calls.is_empty()
                    && (kind != "response.completed"
                        || event.response.error.is_some()
                        || event
                            .response
                            .status
                            .as_deref()
                            .is_some_and(|s| s != "completed")
                        || self.tool_calls.values().any(|acc| !acc.complete))
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                let usage = event.response.usage;
                let mut out = self.emit_usage(usage);
                if kind == "response.incomplete" {
                    self.finish_reason = Some("length".to_string());
                }
                out.extend(self.flush_tool_calls());
                self.terminated = true;
                out
            }
            "response.failed" => {
                let reported = parsed::<ResponseEvent>(data)
                    .map(ResponseEvent::reported)
                    .unwrap_or_default();
                self.fail(tag, &reported)
            }
            "error" => {
                let reported = parsed::<ErrorEvent>(data)
                    .map(ErrorEvent::reported)
                    .unwrap_or_default();
                self.fail(tag, &reported)
            }
            "response.created"
            | "response.in_progress"
            | "response.content_part.added"
            | "response.content_part.done"
            | "response.reasoning_summary_part.added"
            | "response.reasoning_summary_part.done"
            | "response.reasoning_summary_text.done"
            | "response.reasoning_text.done" => Vec::new(),
            "" => {
                tracing::debug!(provider = tag, "responses event without a type");
                Vec::new()
            }
            _ => {
                *self.unknown_events.entry(kind.clone()).or_insert(0) += 1;
                tracing::debug!(provider = tag, event = %kind, "unrecognized responses event");
                Vec::new()
            }
        }
    }

    fn fail(
        &mut self,
        tag: &'static str,
        reported: &UpstreamError,
    ) -> Vec<Result<ChatEvent, ProviderError>> {
        self.finish_reason = Some("error".to_string());
        self.terminated = true;
        vec![Err(classify_mid_stream_error(tag, reported))]
    }

    fn text_delta(&mut self, data: &str) -> Vec<Result<ChatEvent, ProviderError>> {
        match parsed::<TextDelta>(data).and_then(|event| event.delta) {
            Some(delta) if !delta.is_empty() => {
                self.saw_output = true;
                self.text_emitted = true;
                vec![Ok(ChatEvent::Delta(delta))]
            }
            _ => Vec::new(),
        }
    }

    fn text_done(&mut self, data: &str) -> Vec<Result<ChatEvent, ProviderError>> {
        if self.text_emitted {
            return Vec::new();
        }
        match parsed::<TextDone>(data).and_then(|event| event.text) {
            Some(text) if !text.is_empty() => {
                self.saw_output = true;
                self.text_emitted = true;
                vec![Ok(ChatEvent::Delta(text))]
            }
            _ => Vec::new(),
        }
    }

    fn item_added(&mut self, data: &str) -> Vec<Result<ChatEvent, ProviderError>> {
        let Some(OutputItemEvent { output_index, item }) = parsed::<OutputItemEvent>(data) else {
            return vec![Err(crate::client_tools::invalid_call())];
        };
        let OutputItem::FunctionCall {
            call_id,
            name,
            arguments,
        } = item
        else {
            return Vec::new();
        };
        if self.tool_calls.contains_key(&output_index)
            || output_index > u32::MAX.into()
            || !self.limits.begin()
            || !self
                .limits
                .charge(call_id.len() + name.len() + arguments.len())
            || arguments.len() > crate::client_tools::MAX_ARGUMENTS
            || name.len() > 128
            || call_id.len() > 256
        {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        self.saw_output = true;
        self.tool_calls.insert(
            output_index,
            ToolAccum {
                call_id: call_id.clone(),
                name: name.clone(),
                arguments,
                complete: false,
                item_done: false,
            },
        );
        vec![Ok(ChatEvent::ToolCallDelta {
            index: output_index as u32,
            id: Some(call_id),
            name: Some(name),
            arguments_delta: None,
        })]
    }

    fn arguments_delta(&mut self, data: &str) -> Vec<Result<ChatEvent, ProviderError>> {
        let Some(ArgumentsDelta {
            output_index,
            delta: Some(delta),
        }) = parsed::<ArgumentsDelta>(data)
        else {
            return vec![Err(crate::client_tools::invalid_call())];
        };
        let Some(acc) = self.tool_calls.get_mut(&output_index) else {
            return vec![Err(crate::client_tools::invalid_call())];
        };
        if acc.complete
            || !self.limits.charge(delta.len())
            || acc.arguments.len() + delta.len() > crate::client_tools::MAX_ARGUMENTS
        {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        acc.arguments.push_str(&delta);
        vec![Ok(ChatEvent::ToolCallDelta {
            index: output_index as u32,
            id: None,
            name: None,
            arguments_delta: Some(delta),
        })]
    }

    fn item_done(&mut self, data: &str) -> Vec<Result<ChatEvent, ProviderError>> {
        let Some(OutputItemEvent { output_index, item }) = parsed::<OutputItemEvent>(data) else {
            return vec![Err(crate::client_tools::invalid_call())];
        };
        match item {
            OutputItem::FunctionCall {
                call_id,
                name,
                arguments,
            } => {
                let Some(acc) = self.tool_calls.get_mut(&output_index) else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                if acc.item_done
                    || name.len() > 128
                    || call_id.len() > 256
                    || arguments.len() > crate::client_tools::MAX_ARGUMENTS
                    || (!acc.name.is_empty() && acc.name != name)
                    || (!acc.call_id.is_empty() && acc.call_id != call_id)
                    || (!acc.arguments.is_empty() && acc.arguments != arguments)
                    || !self.limits.charge(
                        arguments.len().saturating_sub(acc.arguments.len())
                            + call_id.len()
                            + name.len(),
                    )
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                acc.name = name;
                acc.call_id = call_id;
                acc.arguments = arguments;
                acc.complete = true;
                acc.item_done = true;
                self.saw_output = true;
                Vec::new()
            }
            OutputItem::Message { content } if !self.text_emitted => {
                let text: String = content
                    .into_iter()
                    .filter_map(|part| match part {
                        MessagePart::OutputText { text } => Some(text),
                        MessagePart::Other => None,
                    })
                    .collect();
                if text.is_empty() {
                    return Vec::new();
                }
                self.saw_output = true;
                self.text_emitted = true;
                vec![Ok(ChatEvent::Delta(text))]
            }
            _ => Vec::new(),
        }
    }

    fn emit_usage(
        &mut self,
        usage: Option<ResponseUsage>,
    ) -> Vec<Result<ChatEvent, ProviderError>> {
        let Some(usage) = usage.filter(|_| !self.usage_emitted) else {
            return Vec::new();
        };
        self.usage_emitted = true;
        let reasoning_tokens = usage
            .output_tokens_details
            .and_then(|details| details.reasoning_tokens);
        self.output_tokens = usage.output_tokens;
        self.reasoning_tokens = reasoning_tokens.unwrap_or(0);
        vec![Ok(ChatEvent::Usage {
            prompt_tokens: usage.input_tokens,
            completion_tokens: usage.output_tokens,
            reasoning_tokens,
            cache_read_tokens: usage
                .input_tokens_details
                .and_then(|details| details.cached_tokens),
            cache_write_tokens: None,
        })]
    }

    fn flush_tool_calls(&mut self) -> Vec<Result<ChatEvent, ProviderError>> {
        if self.flushed {
            return Vec::new();
        }
        self.flushed = true;
        let mut out = Vec::new();
        for (_, acc) in std::mem::take(&mut self.tool_calls) {
            if self.finish_reason.is_none() {
                self.finish_reason = Some("tool_calls".to_string());
            }
            out.push(Ok(ChatEvent::ToolCall {
                id: acc.call_id,
                name: acc.name,
                arguments: acc.arguments,
            }));
        }
        out
    }

    pub fn finalize(&mut self) -> Vec<Result<ChatEvent, ProviderError>> {
        if !self.tool_calls.is_empty() {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        let mut out = Vec::new();
        let reason = self
            .finish_reason
            .clone()
            .unwrap_or_else(|| "stop".to_string());
        out.push(Ok(ChatEvent::Done {
            finish_reason: reason,
        }));
        out
    }
}

#[cfg(test)]
#[path = "responses_tests.rs"]
mod tests;
