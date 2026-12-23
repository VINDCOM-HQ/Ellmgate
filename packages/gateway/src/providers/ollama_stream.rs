use std::time::Duration;

use futures::stream::{BoxStream, StreamExt};
use serde::Deserialize;
use serde_json::{Map, Value};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::providers::common::map_send_error;
use crate::providers::upstream_error::UpstreamError;
use crate::providers::{ChatEvent, ProviderError, UpstreamFault};

const MAX_LINE_BYTES: usize = 1024 * 1024;

#[derive(Default)]
pub(super) struct NativeStream {
    done: bool,
    tool_calls: bool,
}

#[derive(Deserialize)]
struct NativeChunk {
    #[serde(default)]
    message: NativeMessage,
    #[serde(default)]
    done: bool,
    done_reason: Option<String>,
    prompt_eval_count: Option<u32>,
    eval_count: Option<u32>,
    error: Option<String>,
}

#[derive(Default, Deserialize)]
struct NativeMessage {
    #[serde(default)]
    content: String,
    #[serde(default)]
    thinking: String,
    #[serde(default)]
    tool_calls: Vec<NativeToolCall>,
}

#[derive(Deserialize)]
struct NativeToolCall {
    function: NativeToolFunction,
}

#[derive(Deserialize)]
struct NativeToolFunction {
    name: String,
    arguments: Map<String, Value>,
}

impl NativeStream {
    pub(super) fn decode(&mut self, line: &[u8]) -> Result<Vec<ChatEvent>, ProviderError> {
        if line.iter().all(u8::is_ascii_whitespace) {
            return Ok(Vec::new());
        }
        let reply: NativeChunk = serde_json::from_slice(line)
            .map_err(|_| ProviderError::Upstream(UpstreamFault::UnreadableReply))?;
        if let Some(error) = &reply.error {
            if UpstreamError::from_service(None, Some(error)).signals_context_overflow() {
                return Err(ProviderError::ContextWindowExceeded);
            }
            return Err(ProviderError::Upstream(UpstreamFault::ReportedFailure));
        }
        let mut events = Vec::new();
        if !reply.message.thinking.is_empty() {
            events.push(ChatEvent::Reasoning {
                thinking: reply.message.thinking,
            });
        }
        if !reply.message.content.is_empty() {
            events.push(ChatEvent::Delta(reply.message.content));
        }
        for call in reply.message.tool_calls {
            self.tool_calls = true;
            events.push(ChatEvent::ToolCall {
                id: format!("call_{}", uuid::Uuid::new_v4().simple()),
                name: call.function.name,
                arguments: Value::Object(call.function.arguments).to_string(),
            });
        }
        if reply.done {
            if reply.prompt_eval_count.is_some() || reply.eval_count.is_some() {
                events.push(ChatEvent::Usage {
                    prompt_tokens: reply.prompt_eval_count.unwrap_or_default(),
                    completion_tokens: reply.eval_count.unwrap_or_default(),
                    reasoning_tokens: None,
                    cache_read_tokens: None,
                    cache_write_tokens: None,
                });
            }
            let finish_reason = match (reply.done_reason.as_deref(), self.tool_calls) {
                (Some("length"), _) => "length",
                (_, true) => "tool_calls",
                _ => "stop",
            };
            events.push(ChatEvent::Done {
                finish_reason: finish_reason.into(),
            });
            self.done = true;
        }
        Ok(events)
    }
}

async fn read_native(
    response: reqwest::Response,
    sender: &mpsc::Sender<Result<ChatEvent, ProviderError>>,
) -> Result<(), ProviderError> {
    let mut source = response.bytes_stream();
    let mut stream = NativeStream::default();
    let mut line = Vec::new();
    loop {
        let next = tokio::select! {
            () = sender.closed() => return Ok(()),
            next = tokio::time::timeout(Duration::from_secs(60), source.next()) => {
                next.map_err(|_| ProviderError::Timeout)?
            }
        };
        let Some(chunk) = next else {
            break;
        };
        let chunk = chunk.map_err(map_send_error)?;
        for segment in chunk.split_inclusive(|byte| *byte == b'\n') {
            if line.len().saturating_add(segment.len()) > MAX_LINE_BYTES {
                return Err(ProviderError::Upstream(UpstreamFault::UnreadableReply));
            }
            line.extend_from_slice(segment);
            if segment.ends_with(b"\n") {
                for event in stream.decode(&line)? {
                    if sender.send(Ok(event)).await.is_err() {
                        return Ok(());
                    }
                }
                line.clear();
                if stream.done {
                    return Ok(());
                }
            }
        }
    }
    for event in stream.decode(&line)? {
        if sender.send(Ok(event)).await.is_err() {
            return Ok(());
        }
    }
    if stream.done {
        Ok(())
    } else {
        Err(ProviderError::Interrupted)
    }
}

pub(super) fn stream_native(
    response: reqwest::Response,
) -> BoxStream<'static, Result<ChatEvent, ProviderError>> {
    let (sender, receiver) = mpsc::channel(32);
    tokio::spawn(async move {
        if let Err(error) = read_native(response, &sender).await {
            let _ = sender.send(Err(error)).await;
        }
    });
    ReceiverStream::new(receiver).boxed()
}
