use std::collections::VecDeque;

use bytes::Bytes;
use ellmgate_sse::{Event, Limits, Parser};
use futures::stream::{self, BoxStream, StreamExt};

use super::ProviderError;
use super::common::map_body_error;

pub const UPSTREAM_EVENT_BYTES: usize = 16 * 1024 * 1024;

pub type UpstreamEvents = BoxStream<'static, Result<Event, ProviderError>>;

struct UpstreamFrames {
    body: BoxStream<'static, Result<Bytes, reqwest::Error>>,
    parser: Parser,
    pending: VecDeque<Event>,
    finished: bool,
}

pub fn upstream_events(response: reqwest::Response) -> Result<UpstreamEvents, ProviderError> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if !ellmgate_sse::is_event_stream(content_type) {
        return Err(ProviderError::Parse(anyhow::anyhow!(
            "provider reply is not {}",
            ellmgate_sse::CONTENT_TYPE
        )));
    }
    let frames = UpstreamFrames {
        body: response.bytes_stream().boxed(),
        parser: Parser::new(Limits {
            max_line_bytes: UPSTREAM_EVENT_BYTES,
            max_event_bytes: UPSTREAM_EVENT_BYTES,
        }),
        pending: VecDeque::new(),
        finished: false,
    };
    Ok(stream::unfold(frames, next_frame).boxed())
}

async fn next_frame(
    mut frames: UpstreamFrames,
) -> Option<(Result<Event, ProviderError>, UpstreamFrames)> {
    loop {
        if let Some(event) = frames.pending.pop_front() {
            return Some((Ok(event), frames));
        }
        if frames.finished {
            return None;
        }
        match frames.body.next().await {
            Some(Ok(chunk)) => match frames.parser.push(&chunk) {
                Ok(events) => frames.pending.extend(events),
                Err(error) => {
                    frames.finished = true;
                    return Some((Err(ProviderError::Parse(anyhow::Error::new(error))), frames));
                }
            },
            Some(Err(error)) => {
                frames.finished = true;
                return Some((Err(map_body_error(error)), frames));
            }
            None => {
                frames.finished = true;
                let tail = frames.parser.finish();
                frames.pending.extend(tail);
            }
        }
    }
}

#[cfg(test)]
#[path = "upstream_sse_tests.rs"]
mod tests;
