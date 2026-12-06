use std::convert::Infallible;
use std::future::Future;
use std::time::Duration;

use axum::Router;
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tower::{Service, ServiceExt};

const ACCEPT_BACKOFF: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Drained {
    Clean,
    Forced,
}

pub trait Acceptor {
    type Io: AsyncRead + AsyncWrite + Unpin + Send + 'static;

    fn accept_io(&self) -> impl Future<Output = std::io::Result<Self::Io>> + Send;
}

impl Acceptor for TcpListener {
    type Io = tokio::net::TcpStream;

    async fn accept_io(&self) -> std::io::Result<Self::Io> {
        self.accept().await.map(|(stream, _)| stream)
    }
}

#[cfg(unix)]
impl Acceptor for tokio::net::UnixListener {
    type Io = tokio::net::UnixStream;

    async fn accept_io(&self) -> std::io::Result<Self::Io> {
        self.accept().await.map(|(stream, _)| stream)
    }
}

fn is_connection_error(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::ConnectionRefused
            | std::io::ErrorKind::ConnectionAborted
            | std::io::ErrorKind::ConnectionReset
    )
}

async fn back_off(error: std::io::Error, token: &CancellationToken) {
    if is_connection_error(&error) {
        return;
    }
    tracing::warn!(
        event = "engine_accept",
        outcome = "failed",
        error = %error,
        "the engine could not accept a connection and will retry"
    );
    tokio::select! {
        () = token.cancelled() => {}
        () = tokio::time::sleep(ACCEPT_BACKOFF) => {}
    }
}

fn serve_one<Io>(connections: &mut JoinSet<()>, io: Io, service: Router, token: CancellationToken)
where
    Io: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    connections.spawn(async move {
        let hyper_service =
            service_fn(move |request: hyper::Request<Incoming>| service.clone().oneshot(request));
        let connection = hyper::server::conn::http1::Builder::new()
            .serve_connection(TokioIo::new(io), hyper_service)
            .with_upgrades();
        tokio::pin!(connection);
        tokio::select! {
            _ = connection.as_mut() => {}
            () = token.cancelled() => {
                connection.as_mut().graceful_shutdown();
                let _ = connection.await;
            }
        }
    });
}

pub async fn serve<A: Acceptor>(
    listener: A,
    app: Router,
    token: CancellationToken,
    deadline: Duration,
) -> Drained {
    let mut make_service = app.into_make_service();
    let mut connections = JoinSet::new();
    loop {
        while connections.try_join_next().is_some() {}
        let accepted = tokio::select! {
            () = token.cancelled() => break,
            accepted = listener.accept_io() => accepted,
        };
        let io = match accepted {
            Ok(io) => io,
            Err(error) => {
                back_off(error, &token).await;
                continue;
            }
        };
        let service: Router = make_service
            .call(&io)
            .await
            .unwrap_or_else(|never: Infallible| match never {});
        serve_one(&mut connections, io, service, token.clone());
    }
    drop(listener);
    let drain_all = async { while connections.join_next().await.is_some() {} };
    if tokio::time::timeout(deadline, drain_all).await.is_ok() {
        return Drained::Clean;
    }
    connections.abort_all();
    while connections.join_next().await.is_some() {}
    Drained::Forced
}

pub fn report(drained: Drained) {
    match drained {
        Drained::Clean => tracing::info!(
            event = "shutdown",
            outcome = "drained",
            "every in-flight request finished before the engine stopped"
        ),
        Drained::Forced => tracing::warn!(
            event = "shutdown",
            outcome = "forced",
            "in-flight requests did not finish within the drain deadline and were closed"
        ),
    }
}

#[cfg(test)]
#[path = "serve_drain_tests.rs"]
mod tests;
