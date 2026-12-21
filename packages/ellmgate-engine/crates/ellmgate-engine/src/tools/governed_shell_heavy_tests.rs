use std::collections::HashSet;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use super::governed_shell::{RunError, ShellOutcome, ShellRun, run};
use super::shell_invocation::ShellProfile;
use crate::resources::heavy_shell::{HeavyPermit, machine_gate};
use crate::resources::overrides::{Adjustable, ProbeGuard, install, machine};
use crate::resources::{MachineProbe, MachineSample};
use crate::shell_cwd_probe::test_support::{SandboxFree, bash_shell};

pub(crate) static HEAVY_TESTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) const HEAVY: &str = "make --dry-run --version > /dev/null 2>&1; echo ran";
const LIGHT: &str = "echo light";
const PATIENCE: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_millis(10);

type Attempt = Result<ShellOutcome, RunError>;

pub(crate) fn never() -> bool {
    false
}

pub(crate) fn one_heavy_place() -> ProbeGuard {
    install(
        crate::delegation::limits::MACHINE_KEY,
        Adjustable::new(machine(2, 64)),
    )
}

#[derive(Default)]
struct WatchedMachine {
    callers: Mutex<HashSet<ThreadId>>,
}

impl MachineProbe for WatchedMachine {
    fn sample(&self) -> MachineSample {
        self.callers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(std::thread::current().id());
        machine(2, 64)
    }
}

impl WatchedMachine {
    fn sampled_by(&self, thread: ThreadId) -> bool {
        self.callers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(&thread)
    }
}

fn watched_heavy_place() -> (Arc<WatchedMachine>, ProbeGuard) {
    let watched = Arc::new(WatchedMachine::default());
    let guard = install(crate::delegation::limits::MACHINE_KEY, watched.clone());
    (watched, guard)
}

fn waits_for_a_heavy_place(watched: &WatchedMachine, thread: ThreadId) -> bool {
    let deadline = Instant::now() + PATIENCE;
    while Instant::now() < deadline {
        if watched.sampled_by(thread) {
            return true;
        }
        std::thread::sleep(POLL);
    }
    false
}

fn shell_run(
    command: &str,
    cancel: Option<&tokio_util::sync::CancellationToken>,
    web_policy_directory: Option<&str>,
    cwd: &str,
) -> Attempt {
    let shell = bash_shell();
    run(&ShellRun {
        shell: &shell,
        command,
        profile: ShellProfile::Plain,
        positional: &[],
        extra_env: &[],
        base_env: None,
        workspace: cwd,
        cwd,
        web_policy_directory,
        timeout: Some(Duration::from_secs(60)),
        cancel,
        stop_session: None,
        background_owner: None,
    })
}

struct Launched {
    outcome: mpsc::Receiver<Attempt>,
    thread: ThreadId,
    held: Option<HeavyPermit<'static>>,
}

fn launched_behind_a_taken_place(
    command: &'static str,
    cancel: Option<tokio_util::sync::CancellationToken>,
) -> Launched {
    let (ready_sender, ready) = mpsc::channel();
    let (go, go_receiver) = mpsc::channel::<()>();
    let (sender, outcome) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _guard = SandboxFree::new();
        let _ = ready_sender.send(());
        if go_receiver.recv().is_err() {
            return;
        }
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        let _ = sender.send(shell_run(command, cancel.as_ref(), None, &cwd));
    });
    let thread = worker.thread().id();
    ready
        .recv_timeout(PATIENCE)
        .unwrap_or_else(|_| panic!("the command thread is ready to run"));
    let held = machine_gate().acquire(&|| 1, &never);
    assert!(held.is_some(), "the test takes the only heavy place");
    let _ = go.send(());
    Launched {
        outcome,
        thread,
        held,
    }
}

fn settled(outcome: &mpsc::Receiver<Attempt>, context: &str) -> Attempt {
    outcome
        .recv_timeout(PATIENCE)
        .unwrap_or_else(|_| panic!("{context}"))
}

#[test]
fn a_heavy_command_waits_while_the_heavy_places_are_taken() {
    let _serial = HEAVY_TESTS.blocking_lock();
    let (watched, _probe) = watched_heavy_place();
    let heavy = launched_behind_a_taken_place(HEAVY, None);
    assert!(
        waits_for_a_heavy_place(&watched, heavy.thread),
        "the heavy command reaches the heavy gate"
    );
    assert!(
        matches!(heavy.outcome.try_recv(), Err(mpsc::TryRecvError::Empty)),
        "the heavy command waits while the place is taken"
    );
    drop(heavy.held);
    let outcome = settled(
        &heavy.outcome,
        "the heavy command runs once the place frees",
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert!(outcome.stdout.contains("ran"), "{outcome:?}");
}

#[test]
fn ordinary_commands_never_wait_for_heavy_places() {
    let _serial = HEAVY_TESTS.blocking_lock();
    let (watched, _probe) = watched_heavy_place();
    let light = launched_behind_a_taken_place(LIGHT, None);
    let outcome = settled(&light.outcome, "an ordinary command runs at once");
    drop(light.held);
    assert!(
        !watched.sampled_by(light.thread),
        "no heavy place is sought"
    );
    let outcome = outcome.unwrap_or_else(|error| panic!("{error}"));
    assert!(outcome.stdout.contains("light"), "{outcome:?}");
}

#[test]
fn a_stopped_heavy_command_never_starts() {
    let _serial = HEAVY_TESTS.blocking_lock();
    let (watched, _probe) = watched_heavy_place();
    let token = tokio_util::sync::CancellationToken::new();
    let heavy = launched_behind_a_taken_place(HEAVY, Some(token.clone()));
    assert!(
        waits_for_a_heavy_place(&watched, heavy.thread),
        "the heavy command reaches the heavy gate"
    );
    token.cancel();
    let outcome = settled(&heavy.outcome, "the stopped wait ends");
    drop(heavy.held);
    let outcome = outcome.unwrap_or_else(|error| panic!("{error}"));
    assert!(outcome.cancelled, "{outcome:?}");
    assert!(!outcome.stdout.contains("ran"), "{outcome:?}");
}

#[test]
fn a_refused_heavy_command_never_waits_for_a_heavy_place() {
    let _serial = HEAVY_TESTS.blocking_lock();
    let (watched, _probe) = watched_heavy_place();
    let refused = launched_behind_a_taken_place("make --version\0; echo ran", None);
    let outcome = settled(
        &refused.outcome,
        "the refusal comes while the place is taken",
    );
    drop(refused.held);
    assert!(
        matches!(outcome, Err(RunError::Refused(_))),
        "the refusal comes before any wait: {outcome:?}"
    );
    assert!(
        !watched.sampled_by(refused.thread),
        "a refused command never seeks a heavy place"
    );
}

#[test]
fn a_web_denied_heavy_command_never_waits_for_a_heavy_place() {
    let _serial = HEAVY_TESTS.blocking_lock();
    let workspace = super::web_access_wiring_tests::GovernedWorkspace::new(
        "heavy-web-denied",
        super::web_access_wiring_tests::blocklist(&["blocked.example"]),
    );
    let (watched, _probe) = watched_heavy_place();
    let held = machine_gate().acquire(&|| 1, &never);
    let (finished, release) = mpsc::channel::<()>();
    let releaser = std::thread::spawn(move || {
        let _ = release.recv_timeout(PATIENCE);
        drop(held);
    });
    let directory = workspace.directory();
    let outcome = shell_run(
        "make --dry-run --version > /dev/null 2>&1; curl https://blocked.example/x",
        None,
        Some(&directory),
        &directory,
    );
    let _ = finished.send(());
    let _ = releaser.join();
    assert!(
        matches!(outcome, Err(RunError::PolicyDenied(_))),
        "{outcome:?}"
    );
    assert!(
        !watched.sampled_by(std::thread::current().id()),
        "the web policy refusal comes before any heavy wait"
    );
}
