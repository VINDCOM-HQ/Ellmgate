use std::convert::Infallible;
use std::fmt;

use axum::body::Body;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use futures::{Stream, StreamExt};
use serde::Serialize;

#[derive(Clone, PartialEq, Eq)]
pub enum Event {
    House { name: String, data: String },
    Named { name: String, data: String },
    Data(String),
}

impl Event {
    pub fn house(name: &str, data: String) -> Self {
        Self::House {
            name: name.to_string(),
            data,
        }
    }

    pub fn named(name: &str, data: String) -> Self {
        Self::Named {
            name: name.to_string(),
            data,
        }
    }

    pub fn named_json(name: &str, data: &impl Serialize) -> Self {
        Self::named(name, serde_json::to_string(data).unwrap_or_default())
    }

    pub fn data(data: impl Into<String>) -> Self {
        Self::Data(data.into())
    }

    pub fn unnumbered(&self) -> Option<String> {
        match self {
            Self::House { name, data } | Self::Named { name, data } => {
                ellmgate_sse::encode_named(name, data).ok()
            }
            Self::Data(data) => Some(ellmgate_sse::encode_data(data)),
        }
    }

    pub fn encode(&self, ids: &ellmgate_sse::EventIds) -> Option<String> {
        match self {
            Self::House { name, data } => {
                ellmgate_sse::encode_event(name, &ids.next().to_string(), data).ok()
            }
            Self::Named { .. } | Self::Data(_) => self.unnumbered(),
        }
    }
}

impl fmt::Debug for Event {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{:?}", self.unnumbered().unwrap_or_default())
    }
}

pub fn event_stream_response(frames: impl Stream<Item = String> + Send + 'static) -> Response {
    let body = ellmgate_sse::with_keepalive(frames, ellmgate_sse::KEEPALIVE_INTERVAL)
        .map(Ok::<String, Infallible>);
    (
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(ellmgate_sse::CONTENT_TYPE),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        Body::from_stream(body),
    )
        .into_response()
}

#[cfg(test)]
#[path = "sse_frame_tests.rs"]
mod tests;
