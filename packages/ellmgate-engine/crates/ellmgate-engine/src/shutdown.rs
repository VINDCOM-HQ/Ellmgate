use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use futures_util::{Stream, StreamExt};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ShutdownReason {
    Interrupt,
    #[cfg(unix)]
    Terminate,
}

impl ShutdownReason {
    fn signal(self) -> &'static str {
        match self {
            Self::Interrupt => "SIGINT",
            #[cfg(unix)]
            Self::Terminate => "SIGTERM",
        }
    }
}

pub(crate) struct ShutdownSignals {
    #[cfg(unix)]
    terminate: Option<tokio::signal::unix::Signal>,
}

impl ShutdownSignals {
    pub(crate) fn install() -> Self {
        Self {
            #[cfg(unix)]
            terminate: install_terminate(),
        }
    }

    pub(crate) async fn received(self) -> ShutdownReason {
        #[cfg(unix)]
        {
            let terminate = async {
                match self.terminate {
                    Some(mut signal) => {
                        signal.recv().await;
                    }
                    None => std::future::pending::<()>().await,
                }
            };
            tokio::select! {
                () = interrupt() => ShutdownReason::Interrupt,
                () = terminate => ShutdownReason::Terminate,
            }
        }
        #[cfg(not(unix))]
        {
            interrupt().await;
            ShutdownReason::Interrupt
        }
    }
}

#[cfg(unix)]
fn install_terminate() -> Option<tokio::signal::unix::Signal> {
    match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        Ok(signal) => Some(signal),
        Err(_) => {
            tracing::warn!(
                event = "shutdown",
                outcome = "degraded",
                "the engine could not listen for SIGTERM; only SIGINT stops it gracefully"
            );
            None
        }
    }
}

async fn interrupt() {
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
}

pub const DRAIN_DEADLINE: Duration = Duration::from_secs(7);
pub const FLUSH_DEADLINE: Duration = Duration::from_secs(2);
const CONTAINER_STOP_TIMEOUT_SECS: u64 = 10;
const EXIT_MARGIN_SECS: u64 = 1;
const _: () = assert!(
    DRAIN_DEADLINE.as_secs() + FLUSH_DEADLINE.as_secs() + EXIT_MARGIN_SECS
        <= CONTAINER_STOP_TIMEOUT_SECS
);

pub fn token() -> CancellationToken {
    static TOKEN: OnceLock<CancellationToken> = OnceLock::new();
    TOKEN.get_or_init(CancellationToken::new).clone()
}

fn watch_signals_into(token: CancellationToken) {
    let signals = ShutdownSignals::install();
    tokio::spawn(async move {
        let reason = signals.received().await;
        tracing::info!(
            event = "shutdown",
            signal = reason.signal(),
            "the engine is shutting down gracefully"
        );
        token.cancel();
    });
}

pub fn watch_signals() {
    watch_signals_into(token());
}

pub(crate) fn until_cancelled<S: Stream>(
    stream: S,
    token: CancellationToken,
) -> impl Stream<Item = S::Item> {
    stream.take_until(token.cancelled_owned())
}

pub(crate) fn until_shutdown<S: Stream>(stream: S) -> impl Stream<Item = S::Item> {
    until_cancelled(stream, token())
}

pub(crate) async fn or_cancelled(work: impl Future<Output = ()>, token: CancellationToken) {
    tokio::select! {
        () = work => {}
        () = token.cancelled() => {}
    }
}

pub(crate) async fn or_shutdown(work: impl Future<Output = ()>) {
    or_cancelled(work, token()).await;
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn send_sigterm() {
        let status = std::process::Command::new("kill")
            .args(["-TERM", &std::process::id().to_string()])
            .status()
            .expect("kill");
        assert!(status.success());
    }

    #[tokio::test]
    async fn sigterm_requests_a_graceful_shutdown() {
        let signals = ShutdownSignals::install();
        send_sigterm();
        let reason = tokio::time::timeout(Duration::from_secs(10), signals.received())
            .await
            .expect("the shutdown signal arrived");
        assert_eq!(reason, ShutdownReason::Terminate);
    }

    #[tokio::test]
    async fn sigterm_cancels_the_shutdown_token() {
        let token = CancellationToken::new();
        watch_signals_into(token.clone());
        send_sigterm();
        tokio::time::timeout(Duration::from_secs(10), token.cancelled())
            .await
            .expect("the shutdown token was cancelled");
    }

    #[test]
    fn draining_and_flushing_fit_inside_the_default_container_stop_timeout() {
        let budget = DRAIN_DEADLINE + FLUSH_DEADLINE + Duration::from_secs(EXIT_MARGIN_SECS);
        assert!(budget <= Duration::from_secs(CONTAINER_STOP_TIMEOUT_SECS));
    }

    #[test]
    fn each_reason_names_its_signal() {
        assert_eq!(ShutdownReason::Interrupt.signal(), "SIGINT");
        assert_eq!(ShutdownReason::Terminate.signal(), "SIGTERM");
    }
}
