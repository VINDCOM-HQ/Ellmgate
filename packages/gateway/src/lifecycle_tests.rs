use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::Lifecycle;

#[tokio::test(start_paused = true)]
async fn tracked_tasks_finish_inside_the_drain_window() {
    let lifecycle = Lifecycle::new();
    let finished = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&finished);
    lifecycle.spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        flag.store(true, Ordering::SeqCst);
    });

    let unfinished = lifecycle.drain_tasks(Duration::from_secs(1)).await;

    assert_eq!(unfinished, 0);
    assert!(finished.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn a_zero_window_does_not_wait() {
    let lifecycle = Lifecycle::new();
    lifecycle.spawn(std::future::pending::<()>());
    let started = tokio::time::Instant::now();

    let unfinished = lifecycle.drain_tasks(Duration::ZERO).await;

    assert_eq!(unfinished, 1);
    assert_eq!(started.elapsed(), Duration::ZERO);
}

#[test]
fn draining_starts_false_and_latches() {
    let lifecycle = Lifecycle::new();
    assert!(!lifecycle.is_draining());
    lifecycle.begin_draining();
    lifecycle.begin_draining();
    assert!(lifecycle.is_draining());
}

#[test]
fn stream_cutoff_reaches_every_holder() {
    let lifecycle = Lifecycle::new();
    let held = lifecycle.stream_cutoff();
    let clone = lifecycle.clone();
    assert!(!held.is_cancelled());
    clone.cut_off_streams();
    assert!(held.is_cancelled());
    assert!(lifecycle.stream_cutoff().is_cancelled());
}

#[test]
fn separate_lifecycles_are_independent() {
    let first = Lifecycle::new();
    let second = Lifecycle::new();
    first.cut_off_streams();
    first.begin_draining();
    assert!(!second.stream_cutoff().is_cancelled());
    assert!(!second.is_draining());
}
