use std::convert::Infallible;
use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::EventFrame;
use futures_util::{Stream, StreamExt};
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc};

use crate::AppState;
use crate::api_v1::extract::Workspace;
use crate::event_hub;
use crate::event_kind::{EventKind, Scope};

const EXPIRY_FRAME_GRACE: Duration = Duration::from_millis(250);

struct Frame {
    name: String,
    data: String,
    terminal: bool,
}

impl Frame {
    fn of(frame: &EventFrame) -> Option<Self> {
        let data = serde_json::to_string(frame).ok()?;
        Some(Self {
            name: frame.event.clone(),
            data,
            terminal: false,
        })
    }

    fn engine(kind: EventKind, properties: &Value) -> Option<Self> {
        crate::api_v1::events::frame(kind, None, properties)
            .as_ref()
            .and_then(Self::of)
    }

    fn from_notice(notice: &event_hub::Notice) -> Option<Self> {
        let frame = notice.frame.as_ref()?;
        Self::of(frame).map(|built| Self {
            terminal: is_session_expiry(notice),
            ..built
        })
    }
}

fn is_session_expiry(notice: &event_hub::Notice) -> bool {
    notice.directory == event_hub::GLOBAL_DIRECTORY && notice.kind == Some(EventKind::SignInExpired)
}

fn is_broadcast(notice: &event_hub::Notice) -> bool {
    notice.directory == event_hub::GLOBAL_DIRECTORY
        && notice
            .kind
            .is_some_and(|kind| kind.scope() == Scope::Broadcast)
}

fn gated(
    rx: mpsc::Receiver<Frame>,
    live: impl Fn() -> bool + Send + Sync + 'static,
) -> impl Stream<Item = Frame> {
    let live = std::sync::Arc::new(live);
    futures_util::stream::unfold((rx, false), move |(mut rx, finished)| {
        let live = live.clone();
        async move {
            if finished {
                return None;
            }
            let frame = rx.recv().await?;
            if frame.terminal {
                return Some((frame, (rx, true)));
            }
            if live() {
                return Some((frame, (rx, false)));
            }
            let deadline = tokio::time::Instant::now() + EXPIRY_FRAME_GRACE;
            loop {
                match tokio::time::timeout_at(deadline, rx.recv()).await {
                    Ok(Some(next)) if next.terminal => return Some((next, (rx, true))),
                    Ok(Some(_)) => continue,
                    Ok(None) | Err(_) => return None,
                }
            }
        }
    })
}

fn opening_frames(tx: &mpsc::Sender<Frame>) {
    if let Some(opened) = Frame::engine(EventKind::StreamOpened, &json!({})) {
        let _ = tx.try_send(opened);
    }
    let cached = crate::heartbeat::last_status()
        .and_then(|status| status.get("properties").cloned())
        .and_then(|properties| Frame::engine(EventKind::UsageStatusChanged, &properties));
    if let Some(status) = cached {
        let _ = tx.try_send(status);
    }
}

fn forward(tx: mpsc::Sender<Frame>, wanted: impl Fn(&event_hub::Notice) -> bool + Send + 'static) {
    let mut receiver = event_hub::subscribe();
    tokio::spawn(async move {
        loop {
            match receiver.recv().await {
                Ok(notice) => {
                    let Some(frame) = Frame::from_notice(&notice).filter(|_| wanted(&notice))
                    else {
                        continue;
                    };
                    if tx.send(frame).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let Some(frame) = resync_frame() else {
                        continue;
                    };
                    if tx.send(frame).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

fn resync_frame() -> Option<Frame> {
    Frame::engine(EventKind::StreamResyncRequired, &json!({}))
}

fn numbered(frames: impl Stream<Item = Frame>) -> impl Stream<Item = String> {
    let ids = ellmgate_sse::EventIds::default();
    let opening =
        futures_util::stream::once(async { ellmgate_sse::encode_retry(ellmgate_sse::RETRY_MS) });
    opening.chain(frames.filter_map(move |frame| {
        let encoded =
            ellmgate_sse::encode_event(&frame.name, &ids.next().to_string(), &frame.data).ok();
        std::future::ready(encoded)
    }))
}

fn event_stream_response(frames: impl Stream<Item = String> + Send + 'static) -> Response {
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

fn stream(
    state: AppState,
    wanted: impl Fn(&event_hub::Notice) -> bool + Send + 'static,
) -> Response {
    let (tx, rx) = mpsc::channel::<Frame>(256);
    let generation = crate::runtime_auth::generation();
    let storage = state.storage.clone();
    opening_frames(&tx);
    forward(tx, wanted);
    event_stream_response(crate::shutdown::until_shutdown(numbered(gated(
        rx,
        move || crate::runtime_auth::generation() == generation && storage.ensure_access().is_ok(),
    ))))
}

pub async fn stream_workspace_events(
    State(state): State<AppState>,
    workspace: Workspace,
) -> Response {
    let directory = workspace.0;
    stream(state, move |notice| {
        notice.directory == directory || is_broadcast(notice)
    })
}

pub async fn stream_all_events(State(state): State<AppState>) -> Response {
    stream(state, |_| true)
}

#[cfg(test)]
#[path = "event_tests.rs"]
mod tests;
