use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::ws::WebSocketUpgrade;
use axum::response::sse::{Event, Sse};
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::shutdown::{or_cancelled, until_cancelled};

const GENEROUS: Duration = Duration::from_secs(5);
const SHORT: Duration = Duration::from_millis(250);

struct Harness {
    token: CancellationToken,
    started: mpsc::UnboundedReceiver<()>,
}

fn app(token: CancellationToken, started: mpsc::UnboundedSender<()>) -> Router {
    let slow = started.clone();
    let stuck = started;
    let events = token.clone();
    Router::new()
        .route(
            "/slow",
            get(move || {
                let started = slow.clone();
                async move {
                    let _ = started.send(());
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    "done"
                }
            }),
        )
        .route(
            "/stuck",
            get(move || {
                let started = stuck.clone();
                async move {
                    let _ = started.send(());
                    std::future::pending::<&'static str>().await
                }
            }),
        )
        .route(
            "/events",
            get(move || {
                let token = events.clone();
                async move {
                    Sse::new(until_cancelled(
                        futures_util::stream::pending::<Result<Event, Infallible>>(),
                        token,
                    ))
                }
            }),
        )
        .route(
            "/ws",
            get(move |upgrade: WebSocketUpgrade| {
                let token = token.clone();
                async move {
                    upgrade.on_upgrade(move |mut socket| {
                        or_cancelled(
                            async move {
                                while let Some(Ok(message)) = socket.recv().await {
                                    if socket.send(message).await.is_err() {
                                        return;
                                    }
                                }
                            },
                            token,
                        )
                    })
                }
            }),
        )
}

fn harness() -> (Harness, Router) {
    let token = CancellationToken::new();
    let (sender, started) = mpsc::unbounded_channel();
    let router = app(token.clone(), sender);
    (Harness { token, started }, router)
}

impl Harness {
    async fn in_flight(&mut self) {
        tokio::time::timeout(GENEROUS, self.started.recv())
            .await
            .expect("the handler started in time")
            .expect("handler signal");
    }
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(stream: &mut S, path: &str) {
    let request = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n");
    stream.write_all(request.as_bytes()).await.expect("send");
}

async fn read_head<S: AsyncRead + Unpin>(stream: &mut S) -> String {
    let mut seen = Vec::new();
    let mut byte = [0u8; 1];
    while !seen.ends_with(b"\r\n\r\n") {
        let read = tokio::time::timeout(GENEROUS, stream.read(&mut byte))
            .await
            .expect("headers in time")
            .expect("read");
        assert_ne!(read, 0, "the connection closed before the headers");
        seen.push(byte[0]);
    }
    String::from_utf8_lossy(&seen).into_owned()
}

async fn read_rest<S: AsyncRead + Unpin>(stream: &mut S) -> String {
    let mut rest = Vec::new();
    tokio::time::timeout(GENEROUS, stream.read_to_end(&mut rest))
        .await
        .expect("the connection closed in time")
        .expect("read");
    String::from_utf8_lossy(&rest).into_owned()
}

async fn finished(server: tokio::task::JoinHandle<Drained>) -> Drained {
    tokio::time::timeout(GENEROUS, server)
        .await
        .expect("the server stopped in time")
        .expect("join")
}

async fn in_flight_completes<S: AsyncRead + AsyncWrite + Unpin>(
    mut harness: Harness,
    mut client: S,
    server: tokio::task::JoinHandle<Drained>,
) {
    send(&mut client, "/slow").await;
    harness.in_flight().await;
    harness.token.cancel();
    let response = read_rest(&mut client).await;
    assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
    assert!(response.ends_with("done"), "{response}");
    assert_eq!(finished(server).await, Drained::Clean);
}

async fn event_stream_closes<S: AsyncRead + AsyncWrite + Unpin>(
    harness: Harness,
    mut client: S,
    server: tokio::task::JoinHandle<Drained>,
) {
    send(&mut client, "/events").await;
    assert!(read_head(&mut client).await.starts_with("HTTP/1.1 200 OK"));
    harness.token.cancel();
    read_rest(&mut client).await;
    assert_eq!(finished(server).await, Drained::Clean);
}

async fn upgraded_socket_closes<S: AsyncRead + AsyncWrite + Unpin>(
    harness: Harness,
    client: S,
    server: tokio::task::JoinHandle<Drained>,
) {
    let (mut socket, _) = tokio_tungstenite::client_async("ws://localhost/ws", client)
        .await
        .expect("websocket handshake");
    socket
        .send(tokio_tungstenite::tungstenite::Message::Text("ping".into()))
        .await
        .expect("send");
    let echoed = tokio::time::timeout(GENEROUS, socket.next())
        .await
        .expect("echo in time");
    assert!(matches!(echoed, Some(Ok(_))));
    harness.token.cancel();
    let closed = tokio::time::timeout(GENEROUS, async {
        while let Some(Ok(frame)) = socket.next().await {
            if frame.is_close() {
                break;
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "the upgraded socket stayed open");
    assert_eq!(finished(server).await, Drained::Clean);
}

async fn stuck_connection_is_force_closed<S: AsyncRead + AsyncWrite + Unpin>(
    mut harness: Harness,
    mut client: S,
    server: tokio::task::JoinHandle<Drained>,
) {
    send(&mut client, "/stuck").await;
    harness.in_flight().await;
    let started = Instant::now();
    harness.token.cancel();
    assert_eq!(finished(server).await, Drained::Forced);
    assert!(started.elapsed() >= SHORT);
    assert_eq!(read_rest(&mut client).await, "");
}

mod tcp {
    use tokio::net::{TcpListener, TcpStream};

    use super::*;

    async fn start(deadline: Duration) -> (Harness, TcpStream, tokio::task::JoinHandle<Drained>) {
        let (harness, router) = harness();
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("address");
        let server = tokio::spawn(serve(listener, router, harness.token.clone(), deadline));
        let client = TcpStream::connect(address).await.expect("connect");
        (harness, client, server)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_in_flight_request_completes_before_the_server_stops() {
        let (harness, client, server) = start(GENEROUS).await;
        in_flight_completes(harness, client, server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_event_stream_is_closed_on_shutdown() {
        let (harness, client, server) = start(GENEROUS).await;
        event_stream_closes(harness, client, server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_upgraded_websocket_is_closed_on_shutdown() {
        let (harness, client, server) = start(GENEROUS).await;
        upgraded_socket_closes(harness, client, server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stuck_connection_is_force_closed_at_the_deadline() {
        let (harness, client, server) = start(SHORT).await;
        stuck_connection_is_force_closed(harness, client, server).await;
    }
}

#[cfg(unix)]
mod unix {
    use ellmgate_safe_remove::ScratchDir;
    use tokio::net::{UnixListener, UnixStream};

    use super::*;

    struct Started {
        _scratch: ScratchDir,
        harness: Harness,
        client: UnixStream,
        server: tokio::task::JoinHandle<Drained>,
    }

    async fn start(deadline: Duration) -> Started {
        let (harness, router) = harness();
        let scratch = ScratchDir::new("drain").expect("scratch");
        let path = scratch.path().join("engine.sock");
        let listener = UnixListener::bind(&path).expect("bind");
        let server = tokio::spawn(serve(listener, router, harness.token.clone(), deadline));
        let client = UnixStream::connect(&path).await.expect("connect");
        Started {
            _scratch: scratch,
            harness,
            client,
            server,
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_in_flight_request_completes_before_the_server_stops() {
        let started = start(GENEROUS).await;
        in_flight_completes(started.harness, started.client, started.server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_event_stream_is_closed_on_shutdown() {
        let started = start(GENEROUS).await;
        event_stream_closes(started.harness, started.client, started.server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_upgraded_websocket_is_closed_on_shutdown() {
        let started = start(GENEROUS).await;
        upgraded_socket_closes(started.harness, started.client, started.server).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stuck_connection_is_force_closed_at_the_deadline() {
        let started = start(SHORT).await;
        stuck_connection_is_force_closed(started.harness, started.client, started.server).await;
    }
}
