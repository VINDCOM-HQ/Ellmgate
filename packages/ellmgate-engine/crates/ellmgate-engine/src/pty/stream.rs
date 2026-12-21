use std::future::Future;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::terminal::{
    TERMINAL_CLOSE_NORMAL, TERMINAL_CLOSE_POLICY, TERMINAL_CLOSE_TRY_AGAIN_LATER,
    TERMINAL_CLOSE_UNSUPPORTED_DATA, TerminalServerMessage,
};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use tokio::sync::mpsc;

use super::output::{Frame, OUTPUT_QUEUE_FRAMES};
use super::{exists, not_found, policy, registry};
use crate::AppState;

pub(super) const FRAME_BYTES: usize = 64 * 1024;

type PtyWriter = Arc<Mutex<Box<dyn Write + Send>>>;

pub(super) struct Link {
    pub(super) output: mpsc::Receiver<Frame>,
    pub(super) overflowed: Arc<AtomicBool>,
}

struct Attachment {
    scrollback: Vec<u8>,
    link: Link,
    writer: PtyWriter,
}

fn attach(id: &str) -> Option<Attachment> {
    let mut guard = registry().lock().ok()?;
    let session = guard.get_mut(id)?;
    let attached = session.output.attach(OUTPUT_QUEUE_FRAMES);
    Some(Attachment {
        scrollback: attached.scrollback,
        link: Link {
            output: attached.output,
            overflowed: attached.overflowed,
        },
        writer: Arc::clone(&session.writer),
    })
}

fn prune_subscribers(id: &str) {
    if let Ok(mut guard) = registry().lock()
        && let Some(session) = guard.get_mut(id)
    {
        session.output.prune();
    }
}

fn close(code: u16, reason: &'static str) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: reason.into(),
    }))
}

fn exited_message(exit_code: i64) -> Option<Message> {
    serde_json::to_string(&TerminalServerMessage::Exited { exit_code })
        .ok()
        .map(Message::Text)
}

pub async fn pty_connect(
    ws: WebSocketUpgrade,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> Response {
    if !policy::allows_raw_shell() {
        return policy::refusal();
    }
    if !exists(&id) {
        return not_found();
    }
    ws.on_upgrade(move |socket| crate::shutdown::or_shutdown(handle_socket(socket, id, state)))
        .into_response()
}

async fn write_to_pty(writer: PtyWriter, data: Vec<u8>) {
    let _ = crate::blocking::spawn_blocking(move || {
        if let Ok(mut guard) = writer.lock() {
            let _ = guard.write_all(&data);
            let _ = guard.flush();
        }
    })
    .await;
}

async fn handle_socket(socket: WebSocket, id: String, state: AppState) {
    let (mut sink, mut stream) = socket.split();
    let Some(attachment) = attach(&id) else {
        let _ = sink
            .send(close(TERMINAL_CLOSE_NORMAL, "terminal closed"))
            .await;
        return;
    };
    let writer = attachment.writer;
    tokio::select! {
        () = watch_policy() => {
            let _ = sink.send(close(TERMINAL_CLOSE_POLICY, "terminal restricted")).await;
        }
        () = serve(
            &mut sink,
            &mut stream,
            attachment.scrollback,
            attachment.link,
            move || policy::allows_raw_shell() && crate::session_timeout::terminal_input(&state, crate::clock::now_ms()),
            move |data| write_to_pty(Arc::clone(&writer), data),
        ) => {}
    }
    if !policy::allows_raw_shell() {
        let removed = registry()
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(&id));
        if let Some(mut session) = removed {
            let _ = session.child.kill();
            session.output.close_all();
        }
    }
    prune_subscribers(&id);
}

async fn watch_policy() {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(1));
    loop {
        interval.tick().await;
        if !policy::allows_raw_shell() {
            return;
        }
    }
}

pub(super) async fn serve<S, R, A, W, F>(
    sink: &mut S,
    stream: &mut R,
    scrollback: Vec<u8>,
    link: Link,
    admit: A,
    write: W,
) where
    S: Sink<Message> + Unpin,
    R: Stream<Item = Result<Message, axum::Error>> + Unpin,
    A: Fn() -> bool,
    W: Fn(Vec<u8>) -> F,
    F: Future<Output = ()>,
{
    for chunk in scrollback.chunks(FRAME_BYTES) {
        if sink.send(Message::Binary(chunk.to_vec())).await.is_err() {
            return;
        }
    }
    if let Some(message) = pump(sink, stream, link, admit, write).await {
        let _ = sink.send(message).await;
    }
}

enum Step {
    Continue,
    Finish(Option<Message>),
}

async fn pump<S, R, A, W, F>(
    sink: &mut S,
    stream: &mut R,
    link: Link,
    admit: A,
    write: W,
) -> Option<Message>
where
    S: Sink<Message> + Unpin,
    R: Stream<Item = Result<Message, axum::Error>> + Unpin,
    A: Fn() -> bool,
    W: Fn(Vec<u8>) -> F,
    F: Future<Output = ()>,
{
    let Link {
        mut output,
        overflowed,
    } = link;
    loop {
        let step = tokio::select! {
            frame = output.recv() => outbound(sink, frame, &overflowed).await,
            message = stream.next() => inbound(message, &admit, &write).await,
        };
        if let Step::Finish(message) = step {
            return message;
        }
    }
}

async fn outbound<S>(sink: &mut S, frame: Option<Frame>, overflowed: &AtomicBool) -> Step
where
    S: Sink<Message> + Unpin,
{
    match frame {
        Some(Frame::Output(bytes)) => {
            if sink.send(Message::Binary(bytes.to_vec())).await.is_err() {
                return Step::Finish(None);
            }
            Step::Continue
        }
        Some(Frame::Exited(exit_code)) => {
            if let Some(message) = exited_message(exit_code)
                && sink.send(message).await.is_err()
            {
                return Step::Finish(None);
            }
            Step::Finish(Some(close(TERMINAL_CLOSE_NORMAL, "terminal exited")))
        }
        None if overflowed.load(Ordering::SeqCst) => Step::Finish(Some(close(
            TERMINAL_CLOSE_TRY_AGAIN_LATER,
            "client fell behind the terminal output",
        ))),
        None => Step::Finish(Some(close(TERMINAL_CLOSE_NORMAL, "terminal closed"))),
    }
}

async fn inbound<A, W, F>(
    message: Option<Result<Message, axum::Error>>,
    admit: &A,
    write: &W,
) -> Step
where
    A: Fn() -> bool,
    W: Fn(Vec<u8>) -> F,
    F: Future<Output = ()>,
{
    match message {
        Some(Ok(Message::Binary(data))) => {
            if !admit() {
                return Step::Finish(Some(close(TERMINAL_CLOSE_POLICY, "session expired")));
            }
            write(data).await;
            Step::Continue
        }
        Some(Ok(Message::Text(_))) => Step::Finish(Some(close(
            TERMINAL_CLOSE_UNSUPPORTED_DATA,
            "terminal input travels in binary frames",
        ))),
        Some(Ok(Message::Ping(_) | Message::Pong(_))) => Step::Continue,
        Some(Ok(Message::Close(_)) | Err(_)) | None => Step::Finish(None),
    }
}
