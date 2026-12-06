use std::sync::{Arc, Mutex};
use std::time::Duration;

use ellmgate_gateway::lifecycle::Lifecycle;
use ellmgate_gateway::shutdown::testing::{signals_from, watch_with};
use ellmgate_gateway::shutdown::{
    DrainDeadline, ShutdownPolicy, ShutdownReason, ShutdownRegistrationError, ShutdownWatch, arm,
    drain_http,
};
use futures::StreamExt;
use futures::stream::BoxStream;
use tokio::sync::mpsc;

use crate::capture::{capture, install};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const ALL_REASONS: [ShutdownReason; 7] = [
    ShutdownReason::Interrupt,
    ShutdownReason::Terminate,
    ShutdownReason::CtrlC,
    ShutdownReason::CtrlBreak,
    ShutdownReason::CtrlClose,
    ShutdownReason::CtrlLogoff,
    ShutdownReason::CtrlShutdown,
];

const LONG_WAIT: Duration = Duration::from_secs(3600);

struct Source {
    fire: mpsc::UnboundedSender<()>,
}

impl Source {
    fn fire(&self) -> TestResult {
        self.fire.send(()).map_err(|_| "signal source dropped")?;
        Ok(())
    }
}

fn source() -> (Source, BoxStream<'static, ()>) {
    let (fire, receiver) = mpsc::unbounded_channel();
    let stream = futures::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|()| ((), receiver))
    });
    (Source { fire }, stream.boxed())
}

fn never_fires() -> BoxStream<'static, ()> {
    futures::stream::pending().boxed()
}

fn closed_source() -> BoxStream<'static, ()> {
    futures::stream::empty().boxed()
}

#[derive(Clone, Default)]
struct ExitRecorder(Arc<Mutex<Vec<i32>>>);

impl ExitRecorder {
    fn hook(&self) -> Arc<dyn Fn(i32) + Send + Sync> {
        let codes = Arc::clone(&self.0);
        Arc::new(move |code| {
            if let Ok(mut guard) = codes.lock() {
                guard.push(code);
            }
        })
    }

    fn codes(&self) -> Vec<i32> {
        self.0.lock().map(|codes| codes.clone()).unwrap_or_default()
    }
}

fn serving_watch(
    sources: Vec<(ShutdownReason, BoxStream<'static, ()>)>,
    exits: &ExitRecorder,
) -> Result<ShutdownWatch, ShutdownRegistrationError> {
    let registrations = sources
        .into_iter()
        .map(|(reason, signal)| (reason, Ok(signal)))
        .collect();
    let watch = watch_with(signals_from(registrations)?, exits.hook());
    watch.start_serving();
    Ok(watch)
}

async fn settle() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

#[test]
fn registration_failure_is_an_error_not_a_ready_waiter() {
    install();
    let logs = capture();

    let outcome = signals_from(vec![
        (ShutdownReason::Terminate, Ok(never_fires())),
        (
            ShutdownReason::Interrupt,
            Err(std::io::Error::other("signal driver unavailable")),
        ),
    ]);

    assert!(matches!(
        outcome,
        Err(ShutdownRegistrationError::Unavailable {
            reason: ShutdownReason::Interrupt,
            ..
        })
    ));
    let text = logs.text();
    assert!(text.contains("ERROR"), "{text}");
    assert!(text.contains("reason=\"interrupt\""), "{text}");
    assert!(!text.contains("signal driver unavailable"), "{text}");
}

#[tokio::test]
async fn each_stopping_reason_is_published_and_logged() -> TestResult {
    install();
    for reason in ALL_REASONS
        .into_iter()
        .filter(|reason| reason.stops_gateway())
    {
        let logs = capture();
        let exits = ExitRecorder::default();
        let (fire, stream) = source();
        let watch = serving_watch(
            vec![(reason, stream), (ShutdownReason::Terminate, never_fires())],
            &exits,
        )?;

        fire.fire()?;

        assert_eq!(
            tokio::time::timeout(LONG_WAIT, watch.requested()).await?,
            reason
        );
        let text = logs.text();
        assert!(text.contains("INFO"), "{text}");
        assert!(text.contains("shutdown signal received"), "{text}");
        assert!(
            text.contains(&format!("reason=\"{}\"", reason.as_str())),
            "{text}"
        );
        assert!(exits.codes().is_empty());
    }
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_user_logoff_is_logged_and_does_not_stop_the_gateway() -> TestResult {
    install();
    let logs = capture();
    let exits = ExitRecorder::default();
    let (logoff, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::CtrlLogoff, stream)], &exits)?;

    logoff.fire()?;
    logoff.fire()?;
    let outcome = tokio::time::timeout(LONG_WAIT, watch.requested()).await;

    assert!(outcome.is_err());
    assert!(exits.codes().is_empty());
    let text = logs.text();
    assert!(text.contains("reason=\"ctrl_logoff\""), "{text}");
    assert!(text.contains("keeps serving"), "{text}");
    assert!(!text.contains("shutdown signal received"), "{text}");
    Ok(())
}

#[tokio::test]
async fn the_first_signal_wins_and_a_second_forces_an_immediate_exit() -> TestResult {
    install();
    let logs = capture();
    let exits = ExitRecorder::default();
    let (interrupt, interrupt_stream) = source();
    let (terminate, terminate_stream) = source();
    let watch = serving_watch(
        vec![
            (ShutdownReason::Interrupt, interrupt_stream),
            (ShutdownReason::Terminate, terminate_stream),
        ],
        &exits,
    )?;
    let waiter = tokio::spawn(watch.requested());
    settle().await;

    terminate.fire()?;
    settle().await;
    interrupt.fire()?;
    settle().await;

    assert_eq!(waiter.await?, ShutdownReason::Terminate);
    assert_eq!(
        exits.codes(),
        vec![ShutdownReason::Interrupt.force_exit_code()]
    );
    let text = logs.text();
    assert!(text.contains("second shutdown signal"), "{text}");
    assert!(text.contains("first=\"terminate\""), "{text}");
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_closed_source_does_not_trigger_shutdown() -> TestResult {
    install();
    let logs = capture();
    let exits = ExitRecorder::default();
    let watch = serving_watch(
        vec![
            (ShutdownReason::Interrupt, closed_source()),
            (ShutdownReason::Terminate, never_fires()),
        ],
        &exits,
    )?;

    let outcome = tokio::time::timeout(LONG_WAIT, watch.requested()).await;

    assert!(outcome.is_err());
    assert!(exits.codes().is_empty());
    let text = logs.text();
    assert!(text.contains("ERROR"), "{text}");
    assert!(text.contains("reason=\"interrupt\""), "{text}");
    assert!(!text.contains("shutdown signal received"), "{text}");
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn the_gateway_keeps_serving_when_every_source_closes() -> TestResult {
    install();
    let logs = capture();
    let exits = ExitRecorder::default();
    let watch = serving_watch(
        vec![
            (ShutdownReason::Interrupt, closed_source()),
            (ShutdownReason::Terminate, closed_source()),
        ],
        &exits,
    )?;

    let outcome = tokio::time::timeout(LONG_WAIT, watch.requested()).await;

    assert!(outcome.is_err());
    assert!(exits.codes().is_empty());
    assert!(logs.text().contains("every shutdown signal source closed"));
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn join_task_aborts_and_logs_a_step_that_overruns() {
    install();
    let logs = capture();
    let deadline = DrainDeadline::starting_now(Duration::from_secs(4));
    let handle = tokio::spawn(std::future::pending::<()>());
    let abort = handle.abort_handle();

    let finished = deadline
        .join_task("stuck step", Duration::from_secs(1), Some(handle))
        .await;

    assert!(!finished);
    tokio::task::yield_now().await;
    assert!(abort.is_finished());
    let text = logs.text();
    assert!(text.contains("WARN"), "{text}");
    assert!(text.contains("step=\"stuck step\""), "{text}");
}

#[tokio::test(start_paused = true)]
async fn http_drain_is_cut_off_at_the_reason_budget() -> TestResult {
    install();
    let logs = capture();
    let exits = ExitRecorder::default();
    let (close, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::CtrlClose, stream)], &exits)?;
    let policy = ShutdownPolicy::default();
    let (trigger, observed) = arm(watch, Lifecycle::new(), policy);
    let serve = async move {
        trigger.await;
        std::future::pending::<()>().await;
    };
    close.fire()?;
    settle().await;
    let started = tokio::time::Instant::now();

    let drained = drain_http(serve, observed, policy).await;

    assert_eq!(drained.served, None);
    assert_eq!(drained.reason, Some(ShutdownReason::CtrlClose));
    assert_eq!(
        started.elapsed(),
        policy.plan_for(ShutdownReason::CtrlClose).http
    );
    assert!(drained.deadline.step_limit(LONG_WAIT) > Duration::ZERO);
    assert!(logs.text().contains("WARN"));
    Ok(())
}
