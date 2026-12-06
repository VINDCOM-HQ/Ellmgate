#![allow(clippy::unwrap_used)]

mod common;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Arc, Barrier};
use std::time::Duration;

use common::*;
use ellmgate_engine_store::{
    LEASE_TTL_MS, LeaseHolder, LeaseState, Store, StoreError, StoreOptions, now_ms,
};

const ROLE: &str = "ELLMGATE_STORE_TEST_ROLE";
const ROOT: &str = "ELLMGATE_STORE_TEST_ROOT";
const COUNT: &str = "ELLMGATE_STORE_TEST_COUNT";

fn spawn(role: &str, root: &Path, count: usize) -> Child {
    Command::new(ellmgate_process_self::image_path().unwrap())
        .args(["--exact", "child_worker", "--nocapture", "--test-threads=1"])
        .env(ROLE, role)
        .env(ROOT, root)
        .env(COUNT, count.to_string())
        .spawn()
        .unwrap()
}

fn wait(child: Child) {
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "child process failed: {:?}",
        output.status
    );
}

#[test]
fn child_worker() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let root = PathBuf::from(std::env::var(ROOT).unwrap());
    let count: usize = std::env::var(COUNT).unwrap().parse().unwrap();
    let mut store = open(&root);
    let holder = LeaseHolder::generate().unwrap();
    match role.as_str() {
        "append" => {
            for index in 0..count {
                append(&mut store, SESSION, format!("{index}").as_bytes());
            }
        }
        "lease_busy" => {
            let error = store
                .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
                .unwrap_err();
            assert_eq!(error, StoreError::SessionBusy);
            assert_eq!(error.code(), "session_busy");
            assert!(store.turn_lease_is_live(SESSION, now_ms()).unwrap());
            assert!(
                store
                    .request_turn_cancel(WORKSPACE, SESSION, now_ms())
                    .unwrap()
            );
        }
        "lease_takeover" => {
            let lease = store
                .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
                .unwrap();
            assert_eq!(lease.holder, holder);
        }
        other => panic!("unknown role {other}"),
    }
    assert!(!store.fault().is_faulted());
}

fn assert_contiguous(store: &Store, expected: usize) {
    let rows = store.messages(WORKSPACE, SESSION).unwrap();
    let seqs: Vec<i64> = rows.iter().map(|row| row.seq).collect();
    let unique: HashSet<i64> = seqs.iter().copied().collect();
    assert_eq!(rows.len(), expected);
    assert_eq!(unique.len(), expected);
    assert_eq!(
        seqs,
        (1..=i64::try_from(expected).unwrap()).collect::<Vec<_>>()
    );
    let ids: HashSet<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids.len(), expected);
}

#[test]
fn two_and_three_processes_writing_one_session_allocate_unique_seq() {
    let scratch = ScratchDir::new("procseq");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let children: Vec<Child> = (0..2).map(|_| spawn("append", &root, 60)).collect();
    children.into_iter().for_each(wait);
    assert_contiguous(&store, 120);
    let children: Vec<Child> = (0..3).map(|_| spawn("append", &root, 40)).collect();
    for _ in 0..20 {
        append(&mut store, SESSION, b"parent");
    }
    children.into_iter().for_each(wait);
    assert_contiguous(&store, 260);
    assert!(!store.fault().is_faulted());
}

#[test]
fn a_second_process_gets_session_busy_and_can_cancel_the_running_turn() {
    let scratch = ScratchDir::new("procbusy");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let holder = LeaseHolder::generate().unwrap();
    store
        .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
        .unwrap();
    assert_eq!(
        store.turn_lease_state(SESSION, &holder).unwrap(),
        LeaseState::Held {
            cancel_requested: false
        }
    );
    wait(spawn("lease_busy", &root, 0));
    assert_eq!(
        store
            .renew_turn_lease(SESSION, &holder, now_ms(), LEASE_TTL_MS)
            .unwrap(),
        LeaseState::Held {
            cancel_requested: true
        }
    );
    assert_eq!(
        store.live_turn_leases(now_ms()).unwrap(),
        vec![SESSION.to_owned()]
    );
    assert!(store.release_turn_lease(SESSION, &holder).unwrap());
    assert!(!store.turn_lease_is_live(SESSION, now_ms()).unwrap());
}

#[test]
fn an_expired_lease_is_taken_over_by_another_process() {
    let scratch = ScratchDir::new("proctake");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let holder = LeaseHolder::generate().unwrap();
    store
        .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms() - 60_000, 1_000)
        .unwrap();
    assert!(store.live_turn_leases(now_ms()).unwrap().is_empty());
    wait(spawn("lease_takeover", &root, 0));
    assert_eq!(
        store
            .renew_turn_lease(SESSION, &holder, now_ms(), LEASE_TTL_MS)
            .unwrap(),
        LeaseState::Lost
    );
    assert_eq!(
        store.turn_lease_state(SESSION, &holder).unwrap(),
        LeaseState::Lost
    );
    assert!(!store.release_turn_lease(SESSION, &holder).unwrap());
    assert!(store.turn_lease_is_live(SESSION, now_ms()).unwrap());
}

#[test]
fn separate_handles_on_threads_allocate_unique_seq_and_one_wins_the_lease() {
    let scratch = ScratchDir::new("threads");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let barrier = Arc::new(Barrier::new(4));
    let workers: Vec<_> = (0..4)
        .map(|_| {
            let root = root.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let mut store = open(&root);
                barrier.wait();
                for _ in 0..25 {
                    append(&mut store, SESSION, b"thread");
                }
                let holder = LeaseHolder::generate().unwrap();
                barrier.wait();
                store.acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
            })
        })
        .collect();
    let results: Vec<_> = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect();
    assert_contiguous(&store, 100);
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(
        results
            .iter()
            .filter_map(|result| result.as_ref().err())
            .all(|error| *error == StoreError::SessionBusy)
    );
}

#[test]
fn a_busy_database_is_a_request_error_and_does_not_latch_the_fault() {
    let scratch = ScratchDir::new("busy");
    let root = scratch.root();
    let mut short = StoreOptions::new("test-engine");
    short.probe = local_probe;
    short.busy_timeout = Duration::from_millis(50);
    let mut store = Store::open(&root, cipher(), short).unwrap();
    create_session(&mut store, SESSION);
    let blocker = raw(&root);
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let holder = LeaseHolder::generate().unwrap();
    let error = store
        .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
        .unwrap_err();
    assert_eq!(error, StoreError::Busy);
    assert!(!store.fault().is_faulted());
    blocker.execute_batch("ROLLBACK").unwrap();
    assert!(
        store
            .acquire_turn_lease(WORKSPACE, SESSION, &holder, now_ms(), LEASE_TTL_MS)
            .is_ok()
    );
}

#[test]
fn lease_holders_are_validated() {
    assert!(LeaseHolder::from_token("abc").is_err());
    assert!(LeaseHolder::from_token("zzzzzzzzzz").is_err());
    assert_eq!(
        LeaseHolder::from_token("ABCDEF0123").unwrap().as_str(),
        "abcdef0123"
    );
    assert_eq!(LeaseHolder::generate().unwrap().as_str().len(), 32);
}
