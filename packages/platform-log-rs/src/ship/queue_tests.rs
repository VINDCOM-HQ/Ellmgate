use super::*;
use std::collections::BTreeMap;

fn record(message: &str) -> ShippedLog {
    ShippedLog {
        occurred_at: String::from("t"),
        level: "info",
        message: message.to_string(),
        service: String::from("s"),
        request_id: None,
        trace_id: None,
        session_id: None,
        attributes: BTreeMap::new(),
    }
}

fn messages(queue: &mut BoundedQueue) -> Vec<String> {
    queue
        .take_batch(usize::MAX)
        .into_iter()
        .map(|entry| entry.message)
        .collect()
}

#[test]
fn drops_oldest_when_full_and_counts() {
    let mut queue = BoundedQueue::new(3);
    let dropped: u64 = ["a", "b", "c", "d", "e"]
        .iter()
        .map(|message| queue.push(record(message)))
        .sum();
    assert_eq!(dropped, 2);
    assert_eq!(messages(&mut queue), vec!["c", "d", "e"]);
}

#[test]
fn take_batch_is_fifo_and_bounded() {
    let mut queue = BoundedQueue::new(10);
    for message in ["a", "b", "c"] {
        queue.push(record(message));
    }
    let batch: Vec<String> = queue
        .take_batch(2)
        .into_iter()
        .map(|entry| entry.message)
        .collect();
    assert_eq!(batch, vec!["a", "b"]);
    assert_eq!(queue.len(), 1);
}

#[test]
fn take_within_respects_the_entry_and_byte_budget() {
    let mut queue = BoundedQueue::new(10);
    for message in ["a", "b", "c", "d"] {
        queue.push(record(message));
    }
    let one = record_bytes(&record("a"));
    let budget = BATCH_ENVELOPE_BYTES + one * 2 + 1;
    let batch = queue.take_within(10, budget);
    assert_eq!(batch.len(), 2);
    let body = serde_json::to_vec(&serde_json::json!({ "entries": batch })).expect("json");
    assert_eq!(body.len(), budget);
    assert_eq!(queue.take_within(1, usize::MAX).len(), 1);
    assert_eq!(queue.len(), 1);
}

#[test]
fn take_within_always_takes_at_least_one_record() {
    let mut queue = BoundedQueue::new(10);
    queue.push(record("oversized"));
    assert_eq!(queue.take_within(10, 1).len(), 1);
    assert!(queue.is_empty());
}
