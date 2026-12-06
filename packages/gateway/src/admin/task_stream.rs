use ellmgate_sse::{Event, Limits, ParseError, Parser};
use serde::Deserialize;
use tokio::sync::mpsc;

use crate::error::{GatewayError, Result};

use super::{
    MAX_TASK_STREAM_OUTPUT_BYTES, MAX_TASK_STREAM_PENDING_FRAME_BYTES, task_stream_read_error,
};

pub(crate) const TASK_OUTPUT_APPENDED_EVENT: &str = "task.output.appended";
pub(crate) const TASK_FINISHED_EVENT: &str = "task.finished";
pub(crate) const TASK_FAILED_EVENT: &str = "task.failed";
const TASK_FAILED_MESSAGE: &str = "Sub-agent task failed";

#[derive(Deserialize)]
struct OutputAppended {
    content: String,
}

#[derive(Deserialize)]
struct Finished {
    output: String,
}

pub(super) fn task_stream_limit_error(subject: &str, limit: usize) -> GatewayError {
    GatewayError::Internal(anyhow::anyhow!(
        "task stream {subject} exceeded {limit} bytes"
    ))
}

fn internal(message: impl std::fmt::Display) -> GatewayError {
    GatewayError::Internal(anyhow::anyhow!("{message}"))
}

fn parse_failure(error: ParseError) -> GatewayError {
    match error {
        ParseError::LineTooLong | ParseError::EventTooLarge | ParseError::Failed => {
            task_stream_limit_error("frame", MAX_TASK_STREAM_PENDING_FRAME_BYTES)
        }
    }
}

fn decode<T: for<'de> Deserialize<'de>>(event: &Event) -> Result<T> {
    serde_json::from_str(&event.data)
        .map_err(|error| internal(format!("task stream parse: {error}")))
}

pub(super) struct TaskStream {
    parser: Parser,
    output: Option<String>,
}

impl TaskStream {
    pub(super) fn new() -> Self {
        Self {
            parser: Parser::new(Limits {
                max_line_bytes: MAX_TASK_STREAM_PENDING_FRAME_BYTES,
                max_event_bytes: MAX_TASK_STREAM_PENDING_FRAME_BYTES,
            }),
            output: None,
        }
    }

    pub(super) fn is_finished(&self) -> bool {
        self.output.is_some()
    }

    pub(super) fn push(
        &mut self,
        chunk: &[u8],
        delta_tx: &mpsc::UnboundedSender<String>,
    ) -> Result<()> {
        let events = self.parser.push(chunk).map_err(parse_failure)?;
        self.apply_all(events, delta_tx)
    }

    pub(super) fn finish(mut self) -> Result<String> {
        let (delta_tx, _delta_rx) = mpsc::unbounded_channel();
        let events = self.parser.finish();
        self.apply_all(events, &delta_tx)?;
        self.output
            .ok_or_else(|| internal("task stream ended without a result"))
    }

    fn apply_all(
        &mut self,
        events: Vec<Event>,
        delta_tx: &mpsc::UnboundedSender<String>,
    ) -> Result<()> {
        for event in events {
            if self.is_finished() {
                return Ok(());
            }
            self.apply(&event, delta_tx)?;
        }
        Ok(())
    }

    fn apply(&mut self, event: &Event, delta_tx: &mpsc::UnboundedSender<String>) -> Result<()> {
        match event.event.as_str() {
            TASK_OUTPUT_APPENDED_EVENT => {
                let appended: OutputAppended = decode(event)?;
                if !appended.content.is_empty() {
                    let _ = delta_tx.send(appended.content);
                }
            }
            TASK_FINISHED_EVENT => {
                let finished: Finished = decode(event)?;
                if finished.output.len() > MAX_TASK_STREAM_OUTPUT_BYTES {
                    return Err(task_stream_limit_error(
                        "output",
                        MAX_TASK_STREAM_OUTPUT_BYTES,
                    ));
                }
                self.output = Some(finished.output);
            }
            TASK_FAILED_EVENT => {
                return Err(internal(TASK_FAILED_MESSAGE.to_string()));
            }
            _ => {}
        }
        Ok(())
    }
}

pub(super) async fn read_task_events(
    response: reqwest::Response,
    delta_tx: &mpsc::UnboundedSender<String>,
) -> Result<String> {
    let mut task = TaskStream::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = futures::StreamExt::next(&mut stream).await {
        let chunk = chunk.map_err(task_stream_read_error)?;
        task.push(&chunk, delta_tx)?;
        if task.is_finished() {
            break;
        }
    }
    task.finish()
}

pub(super) async fn drain_task_stream(
    response: reqwest::Response,
    delta_tx: &mpsc::UnboundedSender<String>,
) -> Result<String> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if !ellmgate_sse::is_event_stream(content_type) {
        return Err(internal(format!(
            "task stream reply is not {}",
            ellmgate_sse::CONTENT_TYPE
        )));
    }
    read_task_events(response, delta_tx).await
}
