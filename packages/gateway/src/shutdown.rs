use std::future::Future;
use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures::stream::{BoxStream, Stream, StreamExt};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::lifecycle::Lifecycle;

pub(crate) type SignalStream = BoxStream<'static, ()>;

pub(crate) type ForceExit = Arc<dyn Fn(i32) + Send + Sync>;

pub const BACKGROUND_STEP_CAP: Duration = Duration::from_secs(5);

pub const DRAIN_SECS_ENV: &str = "GATEWAY_SHUTDOWN_DRAIN_SECS";
pub const HTTP_DRAIN_SECS_ENV: &str = "GATEWAY_SHUTDOWN_HTTP_DRAIN_SECS";
pub const READY_DELAY_SECS_ENV: &str = "GATEWAY_SHUTDOWN_READY_DELAY_SECS";

const MAX_DRAIN_SECS: u64 = 3600;
const MAX_READY_DELAY_SECS: u64 = 300;

const STANDARD_DRAIN: DrainPlan = DrainPlan {
    total: Duration::from_secs(8),
    http: Duration::from_secs(5),
};

const HARD_DEADLINE_DRAIN: DrainPlan = DrainPlan {
    total: Duration::from_secs(4),
    http: Duration::from_secs(2),
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownReason {
    Interrupt,
    Terminate,
    CtrlC,
    CtrlBreak,
    CtrlClose,
    CtrlLogoff,
    CtrlShutdown,
}

impl ShutdownReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Interrupt => "interrupt",
            Self::Terminate => "terminate",
            Self::CtrlC => "ctrl_c",
            Self::CtrlBreak => "ctrl_break",
            Self::CtrlClose => "ctrl_close",
            Self::CtrlLogoff => "ctrl_logoff",
            Self::CtrlShutdown => "ctrl_shutdown",
        }
    }

    pub fn stops_gateway(self) -> bool {
        !matches!(self, Self::CtrlLogoff)
    }

    pub fn has_hard_deadline(self) -> bool {
        matches!(
            self,
            Self::CtrlClose | Self::CtrlLogoff | Self::CtrlShutdown
        )
    }

    pub fn force_exit_code(self) -> i32 {
        match self {
            Self::Terminate => 143,
            Self::Interrupt
            | Self::CtrlC
            | Self::CtrlBreak
            | Self::CtrlClose
            | Self::CtrlLogoff
            | Self::CtrlShutdown => 130,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DrainPlan {
    pub total: Duration,
    pub http: Duration,
}

impl DrainPlan {
    pub fn tasks(&self) -> Duration {
        self.total.saturating_sub(self.http) / 2
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ShutdownPolicyError {
    #[error("{name} must be a whole number of seconds from {min} to {max}")]
    OutOfRange {
        name: &'static str,
        min: u64,
        max: u64,
    },
    #[error("{HTTP_DRAIN_SECS_ENV} must be smaller than {DRAIN_SECS_ENV}")]
    HttpWindowNotBelowTotal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShutdownPolicy {
    pub standard: DrainPlan,
    pub ready_delay: Duration,
}

impl Default for ShutdownPolicy {
    fn default() -> Self {
        Self {
            standard: STANDARD_DRAIN,
            ready_delay: Duration::ZERO,
        }
    }
}

fn seconds_setting(
    lookup: &impl Fn(&str) -> Option<String>,
    name: &'static str,
    min: u64,
    max: u64,
    default: Duration,
) -> Result<Duration, ShutdownPolicyError> {
    let Some(raw) = lookup(name).filter(|value| !value.trim().is_empty()) else {
        return Ok(default);
    };
    raw.trim()
        .parse::<u64>()
        .ok()
        .filter(|seconds| (min..=max).contains(seconds))
        .map(Duration::from_secs)
        .ok_or(ShutdownPolicyError::OutOfRange { name, min, max })
}

impl ShutdownPolicy {
    pub fn from_env() -> Result<Self, ShutdownPolicyError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub(crate) fn from_lookup(
        lookup: impl Fn(&str) -> Option<String>,
    ) -> Result<Self, ShutdownPolicyError> {
        let total = seconds_setting(
            &lookup,
            DRAIN_SECS_ENV,
            2,
            MAX_DRAIN_SECS,
            STANDARD_DRAIN.total,
        )?;
        let http = seconds_setting(
            &lookup,
            HTTP_DRAIN_SECS_ENV,
            1,
            MAX_DRAIN_SECS,
            STANDARD_DRAIN.http,
        )?;
        if http >= total {
            return Err(ShutdownPolicyError::HttpWindowNotBelowTotal);
        }
        let ready_delay = seconds_setting(
            &lookup,
            READY_DELAY_SECS_ENV,
            0,
            MAX_READY_DELAY_SECS,
            Duration::ZERO,
        )?;
        Ok(Self {
            standard: DrainPlan { total, http },
            ready_delay,
        })
    }

    pub fn plan_for(&self, reason: ShutdownReason) -> DrainPlan {
        if reason.has_hard_deadline() {
            HARD_DEADLINE_DRAIN
        } else {
            self.standard
        }
    }

    pub fn ready_delay_for(&self, reason: ShutdownReason) -> Duration {
        if reason.has_hard_deadline() {
            Duration::ZERO
        } else {
            self.ready_delay
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ShutdownRegistrationError {
    #[error("could not register the {} shutdown signal handler: {source}", reason.as_str())]
    Unavailable {
        reason: ShutdownReason,
        #[source]
        source: io::Error,
    },
    #[error("no shutdown signal source is available on this platform")]
    NoSources,
}

pub(crate) fn signal_stream<S>(stream: S) -> SignalStream
where
    S: Stream<Item = ()> + Send + 'static,
{
    stream.boxed()
}

pub struct ShutdownSignals {
    sources: Vec<(ShutdownReason, SignalStream)>,
}

impl ShutdownSignals {
    pub fn register() -> Result<Self, ShutdownRegistrationError> {
        Self::from_registrations(platform_registrations())
    }

    pub(crate) fn from_registrations<I>(registrations: I) -> Result<Self, ShutdownRegistrationError>
    where
        I: IntoIterator<Item = (ShutdownReason, io::Result<SignalStream>)>,
    {
        let sources = registrations
            .into_iter()
            .map(|(reason, registration)| match registration {
                Ok(signal) => Ok((reason, signal)),
                Err(source) => {
                    tracing::error!(
                        reason = reason.as_str(),
                        error_kind = %source.kind(),
                        "shutdown signal handler registration failed"
                    );
                    Err(ShutdownRegistrationError::Unavailable { reason, source })
                }
            })
            .collect::<Result<Vec<_>, _>>()?;
        if sources.is_empty() {
            return Err(ShutdownRegistrationError::NoSources);
        }
        Ok(Self { sources })
    }

    pub fn watch(self) -> ShutdownWatch {
        self.watch_with(Arc::new(|code| std::process::exit(code)))
    }

    pub(crate) fn watch_with(self, exit: ForceExit) -> ShutdownWatch {
        let serving = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = watch::channel(None);
        tokio::spawn(watch_signals(
            self.sources,
            Arc::clone(&serving),
            sender,
            exit,
        ));
        ShutdownWatch { serving, receiver }
    }
}

fn tagged(
    (reason, signal): (ShutdownReason, SignalStream),
) -> BoxStream<'static, (ShutdownReason, bool)> {
    signal
        .map(move |()| (reason, true))
        .chain(futures::stream::once(async move { (reason, false) }))
        .boxed()
}

async fn watch_signals(
    sources: Vec<(ShutdownReason, SignalStream)>,
    serving: Arc<AtomicBool>,
    sender: watch::Sender<Option<ShutdownReason>>,
    exit: ForceExit,
) {
    let mut merged = futures::stream::select_all(sources.into_iter().map(tagged));
    let mut accepted: Option<ShutdownReason> = None;
    while let Some((reason, delivered)) = merged.next().await {
        if !delivered {
            tracing::error!(
                reason = reason.as_str(),
                "shutdown signal source closed; that signal can no longer stop the gateway gracefully"
            );
            continue;
        }
        if !reason.stops_gateway() {
            tracing::info!(
                reason = reason.as_str(),
                "user logoff event received; the gateway keeps serving"
            );
            continue;
        }
        if let Some(first) = accepted {
            tracing::warn!(
                reason = reason.as_str(),
                first = first.as_str(),
                "second shutdown signal received; exiting immediately without finishing the drain"
            );
            exit(reason.force_exit_code());
            return;
        }
        if !serving.load(Ordering::Acquire) {
            tracing::warn!(
                reason = reason.as_str(),
                "shutdown signal received during startup; exiting before serving"
            );
            exit(reason.force_exit_code());
            return;
        }
        tracing::info!(reason = reason.as_str(), "shutdown signal received");
        accepted = Some(reason);
        sender.send_replace(Some(reason));
    }
    tracing::error!(
        "every shutdown signal source closed; the gateway keeps serving until the platform stops it"
    );
}

pub struct ShutdownWatch {
    serving: Arc<AtomicBool>,
    receiver: watch::Receiver<Option<ShutdownReason>>,
}

impl ShutdownWatch {
    pub fn start_serving(&self) {
        self.serving.store(true, Ordering::Release);
    }

    pub async fn requested(mut self) -> ShutdownReason {
        let requested = self
            .receiver
            .wait_for(Option::is_some)
            .await
            .ok()
            .and_then(|reason| *reason);
        match requested {
            Some(reason) => reason,
            None => std::future::pending().await,
        }
    }
}

#[cfg(unix)]
fn platform_registrations() -> Vec<(ShutdownReason, io::Result<SignalStream>)> {
    use tokio::signal::unix::{Signal, SignalKind, signal};
    fn listen(signal: Signal) -> SignalStream {
        signal_stream(futures::stream::unfold(signal, |mut signal| async move {
            signal.recv().await.map(|()| ((), signal))
        }))
    }
    vec![
        (
            ShutdownReason::Terminate,
            signal(SignalKind::terminate()).map(listen),
        ),
        (
            ShutdownReason::Interrupt,
            signal(SignalKind::interrupt()).map(listen),
        ),
    ]
}

#[cfg(windows)]
macro_rules! console_event_stream {
    ($register:path) => {
        $register().map(|listener| {
            signal_stream(futures::stream::unfold(
                listener,
                |mut listener| async move { listener.recv().await.map(|()| ((), listener)) },
            ))
        })
    };
}

#[cfg(windows)]
fn platform_registrations() -> Vec<(ShutdownReason, io::Result<SignalStream>)> {
    use tokio::signal::windows;
    vec![
        (
            ShutdownReason::CtrlC,
            console_event_stream!(windows::ctrl_c),
        ),
        (
            ShutdownReason::CtrlBreak,
            console_event_stream!(windows::ctrl_break),
        ),
        (
            ShutdownReason::CtrlClose,
            console_event_stream!(windows::ctrl_close),
        ),
        (
            ShutdownReason::CtrlLogoff,
            console_event_stream!(windows::ctrl_logoff),
        ),
        (
            ShutdownReason::CtrlShutdown,
            console_event_stream!(windows::ctrl_shutdown),
        ),
    ]
}

#[cfg(not(any(unix, windows)))]
fn platform_registrations() -> Vec<(ShutdownReason, io::Result<SignalStream>)> {
    Vec::new()
}

pub struct ShutdownObserved(oneshot::Receiver<ShutdownReason>);

pub fn arm(
    watch: ShutdownWatch,
    lifecycle: Lifecycle,
    policy: ShutdownPolicy,
) -> (impl Future<Output = ()> + Send + 'static, ShutdownObserved) {
    let (sender, receiver) = oneshot::channel();
    let trigger = async move {
        let reason = watch.requested().await;
        lifecycle.begin_draining();
        let delay = policy.ready_delay_for(reason);
        if !delay.is_zero() {
            tracing::info!(
                reason = reason.as_str(),
                delay_secs = delay.as_secs(),
                "readiness withdrawn; still accepting requests before the drain starts"
            );
            tokio::time::sleep(delay).await;
        }
        lifecycle.cut_off_streams();
        if sender.send(reason).is_err() {
            tracing::debug!("shutdown observer was gone when the signal arrived");
        }
    };
    (trigger, ShutdownObserved(receiver))
}

#[derive(Debug, Clone, Copy)]
pub struct DrainDeadline {
    deadline: Instant,
}

impl DrainDeadline {
    pub fn starting_now(budget: Duration) -> Self {
        Self {
            deadline: Instant::now() + budget,
        }
    }

    pub fn step_limit(&self, cap: Duration) -> Duration {
        cap.min(self.deadline.saturating_duration_since(Instant::now()))
    }

    pub async fn join_task(
        &self,
        step: &'static str,
        cap: Duration,
        task: Option<JoinHandle<()>>,
    ) -> bool {
        let Some(mut task) = task else {
            return true;
        };
        match tokio::time::timeout(self.step_limit(cap), &mut task).await {
            Ok(Ok(())) => true,
            Ok(Err(error)) => {
                tracing::warn!(
                    step,
                    panicked = error.is_panic(),
                    "background task ended abnormally during shutdown"
                );
                false
            }
            Err(_) => {
                task.abort();
                tracing::warn!(
                    step,
                    "background task did not stop within the shutdown drain window and was aborted"
                );
                false
            }
        }
    }
}

pub struct Drained<T> {
    pub served: Option<T>,
    pub reason: Option<ShutdownReason>,
    pub plan: DrainPlan,
    pub deadline: DrainDeadline,
}

fn drain_started(
    policy: &ShutdownPolicy,
    reason: Option<ShutdownReason>,
) -> (DrainPlan, DrainDeadline) {
    let plan = reason.map_or(policy.standard, |reason| policy.plan_for(reason));
    (plan, DrainDeadline::starting_now(plan.total))
}

pub async fn drain_http<F>(
    serve: F,
    observed: ShutdownObserved,
    policy: ShutdownPolicy,
) -> Drained<F::Output>
where
    F: Future,
{
    let mut serve = std::pin::pin!(serve);
    let mut receiver = observed.0;
    let reason = tokio::select! {
        biased;
        served = &mut serve => {
            let reason = receiver.try_recv().ok();
            let (plan, deadline) = drain_started(&policy, reason);
            return Drained {
                served: Some(served),
                reason,
                plan,
                deadline,
            };
        }
        reason = async {
            match (&mut receiver).await {
                Ok(reason) => reason,
                Err(_) => std::future::pending().await,
            }
        } => reason,
    };
    let (plan, deadline) = drain_started(&policy, Some(reason));
    let served = match tokio::time::timeout(deadline.step_limit(plan.http), serve).await {
        Ok(served) => Some(served),
        Err(_) => {
            tracing::warn!(
                reason = reason.as_str(),
                drain_ms = u64::try_from(plan.http.as_millis()).unwrap_or(u64::MAX),
                "in-flight requests were still open when the shutdown drain window closed"
            );
            None
        }
    };
    Drained {
        served,
        reason: Some(reason),
        plan,
        deadline,
    }
}

#[cfg(feature = "testing")]
pub mod testing {
    use std::sync::Arc;

    use futures::stream::BoxStream;

    use super::{ShutdownReason, ShutdownRegistrationError, ShutdownSignals, ShutdownWatch};

    pub fn signals_from(
        registrations: Vec<(ShutdownReason, std::io::Result<BoxStream<'static, ()>>)>,
    ) -> Result<ShutdownSignals, ShutdownRegistrationError> {
        ShutdownSignals::from_registrations(registrations)
    }

    pub fn watch_with(
        signals: ShutdownSignals,
        exit: Arc<dyn Fn(i32) + Send + Sync>,
    ) -> ShutdownWatch {
        signals.watch_with(exit)
    }
}

#[cfg(test)]
#[path = "shutdown_tests.rs"]
mod tests;
