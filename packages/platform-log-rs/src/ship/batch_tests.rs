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

fn messages(batch: &Batch) -> Vec<String> {
    let body: serde_json::Value = serde_json::from_slice(batch.body()).expect("json");
    body["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .filter_map(|entry| entry["message"].as_str().map(str::to_string))
        .collect()
}

#[test]
fn an_empty_batch_is_never_built() {
    assert!(Batch::new(Vec::new()).is_none());
}

#[test]
fn the_body_is_the_ingest_envelope() {
    let batch = Batch::new(vec![record("a"), record("b")]).expect("batch");
    assert_eq!(messages(&batch), vec!["a", "b"]);
    assert_eq!(batch.len(), 2);
    assert!(batch.body().starts_with(br#"{"entries":["#));
}

#[test]
fn splitting_keeps_order_and_gives_each_half_a_new_key() {
    let batch = Batch::new(vec![record("a"), record("b"), record("c")]).expect("batch");
    let original = batch.key().to_string();
    let (first, second) = batch.split().expect("halves");
    assert_eq!(messages(&first), vec!["a"]);
    assert_eq!(messages(&second), vec!["b", "c"]);
    assert_ne!(first.key(), original);
    assert_ne!(second.key(), original);
    assert_ne!(first.key(), second.key());
}

#[test]
fn a_single_record_cannot_be_split() {
    assert!(Batch::new(vec![record("a")])
        .expect("batch")
        .split()
        .is_none());
}
