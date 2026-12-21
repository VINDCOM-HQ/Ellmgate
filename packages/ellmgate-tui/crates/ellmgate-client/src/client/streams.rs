use std::collections::VecDeque;

use anyhow::{Context, Result};
use bytes::Bytes;
use ellmgate_engine_api::terminal::{CreateTerminalRequest, Terminal};
use ellmgate_engine_api::{EngineEvent, EventFrame};
use futures_util::StreamExt;
use futures_util::stream::BoxStream;

use super::call::{accept, checked, decode};
use super::{API_PREFIX, Client, segment};
use crate::pty::{PtyConnection, PtyOutput, Utf8Stream, input_frame, output_of};

pub(crate) fn decode_frame(data: &str) -> Result<Option<EngineEvent>> {
    let frame: EventFrame = serde_json::from_str(data).context("event frame")?;
    Ok(frame.decode().ok().flatten())
}

struct EventReader {
    bytes: BoxStream<'static, std::io::Result<Bytes>>,
    parser: ellmgate_sse::Parser,
    pending: VecDeque<Result<EngineEvent>>,
    done: bool,
}

impl EventReader {
    fn queue(&mut self, events: Vec<ellmgate_sse::Event>) {
        self.pending.extend(
            events
                .into_iter()
                .filter_map(|event| decode_frame(&event.data).transpose()),
        );
    }

    fn fail(&mut self, error: anyhow::Error) {
        self.pending.push_back(Err(error.context("sse frame")));
        self.done = true;
    }

    async fn advance(&mut self) {
        match self.bytes.next().await {
            Some(Ok(chunk)) => match self.parser.push(&chunk) {
                Ok(events) => self.queue(events),
                Err(error) => self.fail(anyhow::Error::new(error)),
            },
            Some(Err(error)) => self.fail(anyhow::Error::new(error)),
            None => {
                let events = self.parser.finish();
                self.queue(events);
                self.done = true;
            }
        }
    }
}

pub(crate) fn engine_events(
    bytes: BoxStream<'static, std::io::Result<Bytes>>,
) -> BoxStream<'static, Result<EngineEvent>> {
    let reader = EventReader {
        bytes,
        parser: ellmgate_sse::Parser::new(ellmgate_sse::Limits::default()),
        pending: VecDeque::new(),
        done: false,
    };
    futures_util::stream::unfold(reader, |mut reader| async move {
        loop {
            if let Some(item) = reader.pending.pop_front() {
                return Some((item, reader));
            }
            if reader.done {
                return None;
            }
            reader.advance().await;
        }
    })
    .boxed()
}

fn pty_from_socket<S>(socket: tokio_tungstenite::WebSocketStream<S>) -> PtyConnection
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use futures_util::SinkExt;

    let (mut write, read) = socket.split();

    let (input_tx, mut input_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(chunk) = input_rx.recv().await {
            if write.send(input_frame(chunk)).await.is_err() {
                break;
            }
        }
        let _ = write.close().await;
    });

    let output = read
        .scan(Utf8Stream::default(), |decoder, frame| {
            let item = match frame {
                Ok(message) => output_of(message, decoder),
                Err(_) => Some(PtyOutput::Closed),
            };
            futures_util::future::ready(Some(item))
        })
        .filter_map(futures_util::future::ready)
        .boxed();

    PtyConnection {
        input: input_tx,
        output,
    }
}

impl Client {
    pub async fn create_pty(&self) -> Result<Terminal> {
        let body = CreateTerminalRequest {
            command: None,
            args: None,
            working_directory: None,
            title: None,
            env: None,
        };
        decode(
            self.request(reqwest::Method::POST, "/terminals")
                .json(&body),
            "createTerminal",
        )
        .await
    }

    pub async fn remove_pty(&self, terminal_id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::DELETE,
                &format!("/terminals/{}", segment(terminal_id)),
            ),
            "deleteTerminal",
        )
        .await
    }

    fn socket_request(
        &self,
        url: String,
    ) -> Result<tokio_tungstenite::tungstenite::handshake::client::Request> {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};

        let mut request = url
            .into_client_request()
            .context("terminal stream request")?;
        for (name, value) in self.handshake_headers() {
            request.headers_mut().insert(
                HeaderName::from_bytes(name.as_bytes())?,
                HeaderValue::from_str(&value)?,
            );
        }
        Ok(request)
    }

    pub async fn connect_pty(&self, terminal_id: &str) -> Result<PtyConnection> {
        let path = format!("{API_PREFIX}/terminals/{}/stream", segment(terminal_id));

        #[cfg(unix)]
        if let Some(socket_path) = &self.unix_socket {
            let request = self.socket_request(format!("ws://localhost{path}"))?;
            let stream = tokio::net::UnixStream::connect(socket_path.as_path())
                .await
                .context("terminal unix connect")?;
            let (socket, _response) = tokio_tungstenite::client_async(request, stream)
                .await
                .context("terminal stream connect")?;
            return Ok(pty_from_socket(socket));
        }

        let request = self.socket_request(terminal_socket_url(&self.base, &path)?)?;
        let (socket, _response) = tokio_tungstenite::connect_async(request)
            .await
            .context("terminal stream connect")?;
        Ok(pty_from_socket(socket))
    }

    async fn open_event_stream(
        &self,
        path: &str,
        operation: &str,
    ) -> Result<BoxStream<'static, Result<EngineEvent>>> {
        let response = checked(
            self.get(path)
                .header("accept", "text/event-stream")
                .streaming(),
            operation,
        )
        .await?;
        let content_type = response.header("content-type");
        if !ellmgate_sse::is_event_stream(content_type.as_deref()) {
            anyhow::bail!("the engine answered {operation} without an event stream");
        }
        Ok(engine_events(response.bytes_stream()))
    }

    pub async fn events(&self) -> Result<BoxStream<'static, Result<EngineEvent>>> {
        self.open_event_stream("/events", "streamWorkspaceEvents")
            .await
    }

    pub async fn events_global(&self) -> Result<BoxStream<'static, Result<EngineEvent>>> {
        self.open_event_stream("/events/all", "streamAllEvents")
            .await
    }
}

fn terminal_socket_url(base: &str, path: &str) -> Result<String> {
    if let Some(address) = base.strip_prefix("https://") {
        return Ok(format!("wss://{address}{path}"));
    }
    if let Some(address) = base.strip_prefix("http://") {
        return Ok(format!("ws://{address}{path}"));
    }
    anyhow::bail!(super::INVALID_ENGINE_URL)
}

#[cfg(test)]
mod transport_tests {
    use super::*;

    #[test]
    fn terminal_uses_wss_for_https_and_ws_for_the_local_socket() {
        let path = "/api/v1/terminals/example/stream";
        let remote = Client::for_attach("https://engine.example.test:9443/engine/", false).unwrap();
        let local = Client::new("http://[::1]:4096");
        let denied = Client::new("http://engine.example.test:4096");
        assert_eq!(
            terminal_socket_url(&remote.base, path).unwrap(),
            format!("wss://engine.example.test:9443/engine{path}")
        );
        assert_eq!(
            terminal_socket_url(&local.base, path).unwrap(),
            format!("ws://[::1]:4096{path}")
        );
        assert!(terminal_socket_url(&denied.base, path).is_err());
    }

    #[tokio::test]
    async fn terminal_can_upgrade_an_owned_loopback_listener() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Client::new(format!("http://{}", listener.local_addr().unwrap()));
        let fixture = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            tokio_tungstenite::accept_async(stream).await.unwrap()
        });
        let _terminal = crate::test_http::within(client.connect_pty("example"))
            .await
            .expect("terminal upgrade");
        fixture.await.expect("fixture finished");
    }

    #[tokio::test]
    async fn a_secure_terminal_starts_with_tls() {
        use tokio::io::AsyncReadExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("https://{}", listener.local_addr().unwrap());
        let client = Client::for_attach(&base, false).unwrap();
        let fixture = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut first_byte = [0; 1];
            stream.read_exact(&mut first_byte).await.unwrap();
            first_byte
        });
        assert!(
            crate::test_http::within(client.connect_pty("example"))
                .await
                .is_err()
        );
        assert_eq!(fixture.await.expect("fixture finished"), [0x16]);
    }
}

#[cfg(test)]
#[path = "streams_tests.rs"]
mod tests;
