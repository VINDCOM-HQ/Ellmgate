use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::HeavyGate;

fn never() -> bool {
    false
}

#[test]
fn work_past_the_limit_waits_until_a_place_frees() {
    let gate: &'static HeavyGate = Box::leak(Box::new(HeavyGate::new()));
    let first = gate.acquire(&|| 1, &never);
    assert!(first.is_some());
    assert_eq!(gate.running(), 1);
    let started = Arc::new(AtomicBool::new(false));
    let checks = Arc::new(AtomicUsize::new(0));
    let seen = started.clone();
    let counted = checks.clone();
    let waiter = std::thread::spawn(move || {
        let stopped = || {
            counted.fetch_add(1, Ordering::SeqCst);
            false
        };
        let permit = gate.acquire(&|| 1, &stopped);
        seen.store(permit.is_some(), Ordering::SeqCst);
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while checks.load(Ordering::SeqCst) < 2 && Instant::now() < deadline {
        std::thread::yield_now();
    }
    assert!(
        checks.load(Ordering::SeqCst) >= 2,
        "the second went round the wait"
    );
    assert!(!started.load(Ordering::SeqCst), "the second waits");
    drop(first);
    waiter.join().unwrap_or_else(|_| panic!("the waiter ran"));
    assert!(
        started.load(Ordering::SeqCst),
        "the second runs once the first ends"
    );
    assert_eq!(gate.running(), 0);
}

#[test]
fn a_stopped_wait_gives_up_without_a_place() {
    let gate = HeavyGate::new();
    let _held = gate.acquire(&|| 1, &never);
    let begun = Instant::now();
    let stop_at = begun + Duration::from_millis(150);
    let permit = gate.acquire(&|| 1, &|| Instant::now() >= stop_at);
    assert!(permit.is_none());
    assert!(begun.elapsed() < Duration::from_secs(5));
    assert_eq!(gate.running(), 1);
}

#[test]
fn a_growing_limit_lets_a_waiter_through() {
    let gate = HeavyGate::new();
    let _held = gate.acquire(&|| 1, &never);
    let checks = AtomicUsize::new(0);
    let limit = || {
        if checks.fetch_add(1, Ordering::SeqCst) < 3 {
            1
        } else {
            2
        }
    };
    let permit = gate.acquire(&limit, &never);
    assert!(permit.is_some());
    assert_eq!(gate.running(), 2);
}

#[test]
fn up_to_the_limit_runs_together() {
    let gate = HeavyGate::new();
    let held: Vec<_> = (0..3).filter_map(|_| gate.acquire(&|| 3, &never)).collect();
    assert_eq!(held.len(), 3);
    assert_eq!(gate.running(), 3);
    drop(held);
    assert_eq!(gate.running(), 0);
}
