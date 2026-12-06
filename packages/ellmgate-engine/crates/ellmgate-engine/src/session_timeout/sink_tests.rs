use std::sync::{Arc, Mutex};

use super::*;
use crate::session_timeout::policy::{SessionPolicy, StoredPolicy};
use crate::session_timeout::record::{SessionRecord, principal};

fn record(last_activity_at_ms: u64) -> SessionRecord {
    SessionRecord {
        v: 1,
        principal: principal("deployment", "user"),
        authenticated_at_ms: 1,
        last_activity_at_ms,
        assurance: crate::session_timeout::record::Assurance::IdpAuthTime,
        ended: None,
    }
}

#[test]
fn a_deferred_sink_only_collects_writes() {
    let deferred = Deferred::default();
    deferred.record("console", &record(5)).expect("record");
    deferred
        .policy(
            "console",
            &StoredPolicy::new("deployment", SessionPolicy::default(), None),
        )
        .expect("policy");
    let writes = deferred.take();
    assert_eq!(writes.len(), 2);
    assert!(
        matches!(&writes[0], Write::Record(key, value) if key == "console" && value.last_activity_at_ms == 5)
    );
    assert!(matches!(&writes[1], Write::Policy(key, _) if key == "console"));
    assert!(deferred.take().is_empty());
}

#[test]
fn work_done_under_the_lock_is_queued_in_the_order_the_state_changed() {
    let state = Arc::new(Mutex::new(0u64));
    let (sender, receiver) = std::sync::mpsc::channel();
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let state = state.clone();
            let sender = sender.clone();
            std::thread::spawn(move || {
                for _ in 0..200 {
                    under_lock(&state, |value| {
                        *value += 1;
                        sender.send(*value).expect("send");
                    });
                }
            })
        })
        .collect();
    for thread in threads {
        thread.join().expect("thread");
    }
    drop(sender);
    let queued: Vec<u64> = receiver.into_iter().collect();
    assert_eq!(queued, (1..=1600).collect::<Vec<_>>());
}

#[tokio::test]
async fn the_writer_applies_jobs_in_order_and_acknowledges_each() {
    let applied = Arc::new(Mutex::new(Vec::new()));
    let seen = applied.clone();
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(run_writer(receiver, move |write: Write| {
        if let Write::Record(_, value) = write {
            seen.lock().expect("lock").push(value.last_activity_at_ms);
        }
        Ok(())
    }));
    let mut acks = Vec::new();
    for activity in 1..=20 {
        let (ack, done) = tokio::sync::oneshot::channel();
        sender
            .send(Job {
                writes: vec![Write::Record(String::from("console"), record(activity))],
                ack: Some(ack),
            })
            .expect("send");
        acks.push(done);
    }
    for done in acks {
        assert!(done.await.expect("ack").is_ok());
    }
    drop(sender);
    task.await.expect("writer");
    assert_eq!(*applied.lock().expect("lock"), (1..=20).collect::<Vec<_>>());
}

#[tokio::test]
async fn a_failed_write_is_reported_to_the_waiting_caller() {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(run_writer(receiver, |_: Write| {
        Err(anyhow::anyhow!("storage unavailable"))
    }));
    let (ack, done) = tokio::sync::oneshot::channel();
    sender
        .send(Job {
            writes: vec![Write::Record(String::from("console"), record(1))],
            ack: Some(ack),
        })
        .expect("send");
    assert!(done.await.expect("ack").is_err());
    drop(sender);
    task.await.expect("writer");
}
