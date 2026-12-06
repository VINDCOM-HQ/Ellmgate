use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::StreamExt;
use tokio::sync::mpsc;

use super::{
    DRAIN_SECS_ENV, DrainDeadline, DrainPlan, ForceExit, HTTP_DRAIN_SECS_ENV, READY_DELAY_SECS_ENV,
    ShutdownPolicy, ShutdownPolicyError, ShutdownReason, ShutdownRegistrationError,
    ShutdownSignals, ShutdownWatch, SignalStream, arm, drain_http, signal_stream,
};
use crate::lifecycle::Lifecycle;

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

fn source() -> (Source, SignalStream) {
    let (fire, receiver) = mpsc::unbounded_channel();
    let stream = futures::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|()| ((), receiver))
    });
    (Source { fire }, signal_stream(stream))
}

fn never_fires() -> SignalStream {
    signal_stream(futures::stream::pending())
}

fn closed_source() -> SignalStream {
    signal_stream(futures::stream::empty())
}

#[derive(Clone, Default)]
struct ExitRecorder(Arc<Mutex<Vec<i32>>>);

impl ExitRecorder {
    fn hook(&self) -> ForceExit {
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

fn registered(
    sources: Vec<(ShutdownReason, SignalStream)>,
) -> Result<ShutdownSignals, ShutdownRegistrationError> {
    ShutdownSignals::from_registrations(
        sources
            .into_iter()
            .map(|(reason, signal)| (reason, Ok(signal))),
    )
}

fn serving_watch(
    sources: Vec<(ShutdownReason, SignalStream)>,
    exits: &ExitRecorder,
) -> Result<ShutdownWatch, ShutdownRegistrationError> {
    let watch = registered(sources)?.watch_with(exits.hook());
    watch.start_serving();
    Ok(watch)
}

async fn settle() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

fn lookup(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_string())
    }
}

#[test]
fn registration_error_names_the_signal_in_its_message() {
    let error = ShutdownRegistrationError::Unavailable {
        reason: ShutdownReason::CtrlClose,
        source: io::Error::other("denied"),
    };
    let message = error.to_string();
    assert!(message.contains("ctrl_close"), "{message}");
    assert!(std::error::Error::source(&error).is_some());
}

#[test]
fn registering_no_sources_is_an_error() {
    let outcome = registered(Vec::new());
    assert!(matches!(outcome, Err(ShutdownRegistrationError::NoSources)));
}

#[test]
fn every_reason_has_a_distinct_stable_name() {
    let names: Vec<&str> = ALL_REASONS.iter().map(|reason| reason.as_str()).collect();
    assert_eq!(
        names,
        [
            "interrupt",
            "terminate",
            "ctrl_c",
            "ctrl_break",
            "ctrl_close",
            "ctrl_logoff",
            "ctrl_shutdown"
        ]
    );
}

#[test]
fn force_exit_codes_follow_the_shell_convention() {
    assert_eq!(ShutdownReason::Terminate.force_exit_code(), 143);
    assert_eq!(ShutdownReason::Interrupt.force_exit_code(), 130);
    assert_eq!(ShutdownReason::CtrlC.force_exit_code(), 130);
}

#[tokio::test]
async fn a_signal_during_startup_exits_before_serving() -> TestResult {
    let exits = ExitRecorder::default();
    let (terminate, stream) = source();
    let watch = registered(vec![(ShutdownReason::Terminate, stream)])?.watch_with(exits.hook());

    terminate.fire()?;
    settle().await;

    assert_eq!(exits.codes(), vec![143]);
    drop(watch);
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn waiter_stays_pending_when_no_signal_fires() -> TestResult {
    let exits = ExitRecorder::default();
    let watch = serving_watch(vec![(ShutdownReason::Terminate, never_fires())], &exits)?;
    let outcome = tokio::time::timeout(LONG_WAIT, watch.requested()).await;
    assert!(outcome.is_err());
    Ok(())
}

#[tokio::test]
async fn a_remaining_source_still_works_after_another_closes() -> TestResult {
    let exits = ExitRecorder::default();
    let (terminate, stream) = source();
    let watch = serving_watch(
        vec![
            (ShutdownReason::Interrupt, closed_source()),
            (ShutdownReason::Terminate, stream),
        ],
        &exits,
    )?;
    terminate.fire()?;

    assert_eq!(
        tokio::time::timeout(LONG_WAIT, watch.requested()).await?,
        ShutdownReason::Terminate
    );
    Ok(())
}

#[test]
fn the_default_policy_keeps_the_documented_budgets() -> TestResult {
    let policy = ShutdownPolicy::from_lookup(|_| None)?;
    assert_eq!(policy, ShutdownPolicy::default());
    assert_eq!(policy.standard.total, Duration::from_secs(8));
    assert_eq!(policy.standard.http, Duration::from_secs(5));
    assert_eq!(policy.ready_delay, Duration::ZERO);
    Ok(())
}

#[test]
fn operators_can_raise_the_budgets() -> TestResult {
    let policy = ShutdownPolicy::from_lookup(lookup(&[
        (DRAIN_SECS_ENV, "25"),
        (HTTP_DRAIN_SECS_ENV, " 15 "),
        (READY_DELAY_SECS_ENV, "5"),
    ]))?;
    assert_eq!(
        policy.standard,
        DrainPlan {
            total: Duration::from_secs(25),
            http: Duration::from_secs(15),
        }
    );
    assert_eq!(policy.ready_delay, Duration::from_secs(5));
    assert_eq!(policy.standard.tasks(), Duration::from_secs(5));
    Ok(())
}

#[test]
fn invalid_budgets_are_refused() {
    for (pairs, expected_name) in [
        (&[(DRAIN_SECS_ENV, "eight")][..], DRAIN_SECS_ENV),
        (&[(DRAIN_SECS_ENV, "0")][..], DRAIN_SECS_ENV),
        (&[(DRAIN_SECS_ENV, "-3")][..], DRAIN_SECS_ENV),
        (&[(DRAIN_SECS_ENV, "999999")][..], DRAIN_SECS_ENV),
        (&[(HTTP_DRAIN_SECS_ENV, "0")][..], HTTP_DRAIN_SECS_ENV),
        (&[(READY_DELAY_SECS_ENV, "301")][..], READY_DELAY_SECS_ENV),
    ] {
        let owned: Vec<(String, String)> = pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect();
        let outcome = ShutdownPolicy::from_lookup(|name| {
            owned
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        });
        assert!(
            matches!(outcome, Err(ShutdownPolicyError::OutOfRange { name, .. }) if name == expected_name),
            "{pairs:?}"
        );
    }
    let outcome =
        ShutdownPolicy::from_lookup(lookup(&[(DRAIN_SECS_ENV, "6"), (HTTP_DRAIN_SECS_ENV, "6")]));
    assert_eq!(outcome, Err(ShutdownPolicyError::HttpWindowNotBelowTotal));
}

#[test]
fn hard_deadline_reasons_ignore_raised_budgets_and_the_ready_delay() -> TestResult {
    let policy = ShutdownPolicy::from_lookup(lookup(&[
        (DRAIN_SECS_ENV, "60"),
        (HTTP_DRAIN_SECS_ENV, "40"),
        (READY_DELAY_SECS_ENV, "10"),
    ]))?;
    for reason in [ShutdownReason::CtrlClose, ShutdownReason::CtrlShutdown] {
        let plan = policy.plan_for(reason);
        assert!(plan.total < Duration::from_secs(5), "{reason:?}");
        assert!(plan.http < plan.total, "{reason:?}");
        assert_eq!(policy.ready_delay_for(reason), Duration::ZERO);
    }
    assert_eq!(
        policy.ready_delay_for(ShutdownReason::Terminate),
        Duration::from_secs(10)
    );
    Ok(())
}

#[test]
fn default_budgets_fit_inside_the_container_stop_window() {
    let policy = ShutdownPolicy::default();
    for reason in [
        ShutdownReason::Interrupt,
        ShutdownReason::Terminate,
        ShutdownReason::CtrlC,
        ShutdownReason::CtrlBreak,
    ] {
        let plan = policy.plan_for(reason);
        assert!(plan.total < Duration::from_secs(10), "{reason:?}");
        assert!(plan.http + plan.tasks() < plan.total, "{reason:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn step_limit_never_exceeds_the_remaining_budget() {
    let deadline = DrainDeadline::starting_now(Duration::from_secs(4));
    assert_eq!(
        deadline.step_limit(Duration::from_secs(1)),
        Duration::from_secs(1)
    );
    assert_eq!(
        deadline.step_limit(Duration::from_secs(9)),
        Duration::from_secs(4)
    );

    tokio::time::advance(Duration::from_secs(3)).await;
    assert_eq!(
        deadline.step_limit(Duration::from_secs(9)),
        Duration::from_secs(1)
    );

    tokio::time::advance(Duration::from_secs(5)).await;
    assert_eq!(deadline.step_limit(Duration::from_secs(9)), Duration::ZERO);
}

#[tokio::test(start_paused = true)]
async fn join_task_reports_completion_within_budget() {
    let deadline = DrainDeadline::starting_now(Duration::from_secs(4));
    let handle = tokio::spawn(async {});
    assert!(
        deadline
            .join_task("test step", Duration::from_secs(1), Some(handle))
            .await
    );
    assert!(
        deadline
            .join_task("absent step", Duration::from_secs(1), None)
            .await
    );
}

#[tokio::test(start_paused = true)]
async fn join_task_reports_a_cancelled_step_as_unclean() {
    let deadline = DrainDeadline::starting_now(Duration::from_secs(4));
    let handle = tokio::spawn(std::future::pending::<()>());
    handle.abort();

    let finished = deadline
        .join_task("cancelled step", Duration::from_secs(1), Some(handle))
        .await;

    assert!(!finished);
}

#[tokio::test(start_paused = true)]
async fn serve_that_ends_without_a_signal_is_reported() -> TestResult {
    let exits = ExitRecorder::default();
    let watch = serving_watch(vec![(ShutdownReason::Terminate, never_fires())], &exits)?;
    let (_trigger, observed) = arm(watch, Lifecycle::new(), ShutdownPolicy::default());

    let drained = drain_http(
        std::future::ready(7_u8),
        observed,
        ShutdownPolicy::default(),
    )
    .await;

    assert_eq!(drained.served, Some(7));
    assert_eq!(drained.reason, None);
    assert_eq!(drained.plan, ShutdownPolicy::default().standard);
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn an_idle_gateway_keeps_the_reason_and_its_plan() -> TestResult {
    let exits = ExitRecorder::default();
    let (close, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::CtrlClose, stream)], &exits)?;
    let policy = ShutdownPolicy::default();
    let (trigger, observed) = arm(watch, Lifecycle::new(), policy);
    let serve = async move {
        trigger.await;
        "idle"
    };
    close.fire()?;

    let drained = drain_http(serve, observed, policy).await;

    assert_eq!(drained.served, Some("idle"));
    assert_eq!(drained.reason, Some(ShutdownReason::CtrlClose));
    assert_eq!(drained.plan, policy.plan_for(ShutdownReason::CtrlClose));
    assert_eq!(
        drained.deadline.step_limit(LONG_WAIT),
        policy.plan_for(ShutdownReason::CtrlClose).total
    );
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn http_drain_completes_when_connections_finish_in_time() -> TestResult {
    let exits = ExitRecorder::default();
    let (terminate, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::Terminate, stream)], &exits)?;
    let (trigger, observed) = arm(watch, Lifecycle::new(), ShutdownPolicy::default());
    let serve = async move {
        trigger.await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        "drained"
    };
    terminate.fire()?;

    let drained = drain_http(serve, observed, ShutdownPolicy::default()).await;

    assert_eq!(drained.served, Some("drained"));
    assert_eq!(drained.reason, Some(ShutdownReason::Terminate));
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn readiness_is_withdrawn_before_the_drain_starts() -> TestResult {
    let exits = ExitRecorder::default();
    let (terminate, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::Terminate, stream)], &exits)?;
    let lifecycle = Lifecycle::new();
    let policy = ShutdownPolicy {
        ready_delay: Duration::from_secs(3),
        ..ShutdownPolicy::default()
    };
    let (trigger, observed) = arm(watch, lifecycle.clone(), policy);
    let trigger = tokio::spawn(trigger);
    terminate.fire()?;
    settle().await;

    assert!(lifecycle.is_draining());
    assert!(!trigger.is_finished());

    let started = tokio::time::Instant::now();
    let serve = async move {
        let _ = trigger.await;
        "drained"
    };
    let drained = drain_http(serve, observed, policy).await;

    assert_eq!(drained.served, Some("drained"));
    assert_eq!(started.elapsed(), Duration::from_secs(3));
    Ok(())
}

#[tokio::test]
async fn signal_streams_deliver_every_event() -> TestResult {
    let (fire, mut stream) = source();
    fire.fire()?;
    fire.fire()?;
    assert_eq!(stream.next().await, Some(()));
    assert_eq!(stream.next().await, Some(()));
    Ok(())
}

#[cfg(unix)]
const SIGTERM_CHILD_ENV: &str = "GATEWAY_SHUTDOWN_SIGTERM_CHILD";

#[cfg(unix)]
#[tokio::test]
async fn sigterm_child_process() -> TestResult {
    use std::io::Write;
    if std::env::var_os(SIGTERM_CHILD_ENV).is_none() {
        return Ok(());
    }
    let exits = ExitRecorder::default();
    let watch = ShutdownSignals::register()?.watch_with(exits.hook());
    watch.start_serving();
    writeln!(io::stdout(), "SIGTERM-CHILD-READY")?;
    io::stdout().flush()?;
    let reason = tokio::time::timeout(Duration::from_secs(20), watch.requested()).await?;
    writeln!(io::stdout(), "SIGTERM-CHILD-REASON={}", reason.as_str())?;
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_real_sigterm_in_a_child_process_is_reported_as_terminate() -> TestResult {
    use std::io::BufRead;
    use std::process::{Command, Stdio};

    let mut child = Command::new(ellmgate_process_self::image_path()?)
        .args([
            "--exact",
            "shutdown::tests::sigterm_child_process",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(SIGTERM_CHILD_ENV, "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let stdout = child.stdout.take().ok_or("child stdout unavailable")?;
    let mut lines = io::BufReader::new(stdout).lines();
    loop {
        let line = lines.next().ok_or("child exited before it was ready")??;
        if line.contains("SIGTERM-CHILD-READY") {
            break;
        }
    }

    let killed = Command::new("kill")
        .args(["-TERM", &child.id().to_string()])
        .status()?;
    let remaining: Vec<String> = lines.collect::<Result<_, _>>()?;
    let status = child.wait()?;

    assert!(killed.success());
    assert!(status.success(), "{remaining:?}");
    assert!(
        remaining
            .iter()
            .any(|line| line.contains("SIGTERM-CHILD-REASON=terminate")),
        "{remaining:?}"
    );
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn streams_are_cut_off_when_the_http_drain_starts_not_during_the_ready_delay() -> TestResult {
    let exits = ExitRecorder::default();
    let (terminate, stream) = source();
    let watch = serving_watch(vec![(ShutdownReason::Terminate, stream)], &exits)?;
    let lifecycle = Lifecycle::new();
    let policy = ShutdownPolicy {
        ready_delay: Duration::from_secs(3),
        ..ShutdownPolicy::default()
    };
    let (trigger, _observed) = arm(watch, lifecycle.clone(), policy);
    let trigger = tokio::spawn(trigger);
    terminate.fire()?;
    settle().await;

    assert!(lifecycle.is_draining());
    assert!(!lifecycle.stream_cutoff().is_cancelled());

    trigger.await?;

    assert!(lifecycle.stream_cutoff().is_cancelled());
    Ok(())
}
