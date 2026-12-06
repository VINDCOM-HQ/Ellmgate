use serde_json::{Value, json};

use super::*;

fn user(id: &str, parts: Value) -> Value {
    json!({ "info": { "id": id, "role": "user" }, "parts": parts })
}

fn request(id: &str) -> Value {
    user(id, json!([{ "type": "compaction", "auto": false }]))
}

fn said(id: &str, text: &str) -> Value {
    user(id, json!([{ "type": "text", "text": text }]))
}

fn assistant(id: &str, parent: &str, summary: bool, finish: Value, text: &str) -> Value {
    json!({
        "info": {
            "id": id,
            "role": "assistant",
            "parentId": parent,
            "summary": summary,
            "finish": finish,
        },
        "parts": [{ "type": "text", "text": text }],
    })
}

fn summary(id: &str, parent: &str) -> Value {
    assistant(
        id,
        parent,
        true,
        json!("stop"),
        "## Compaction Summary\n### Session goal\nold goal",
    )
}

fn ids(messages: &[Value]) -> Vec<&str> {
    messages
        .iter()
        .map(|message| {
            message
                .get("info")
                .and_then(|info| info.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("")
        })
        .collect()
}

#[test]
fn starts_at_the_request_answered_by_the_newest_summary() {
    let history = vec![
        said("u1", "old goal"),
        assistant("a1", "u1", false, json!("stop"), "old reply"),
        request("u2"),
        summary("a2", "u2"),
        said("u3", "next"),
        assistant("a3", "u3", false, json!("stop"), "reply"),
    ];
    let kept = since_last_summary(history);
    assert_eq!(ids(&kept), ["u2", "a2", "u3", "a3"]);
}

#[test]
fn history_without_a_summary_is_returned_whole() {
    let history = vec![
        said("u1", "hi"),
        assistant("a1", "u1", false, json!("stop"), "hello"),
    ];
    let kept = since_last_summary(history.clone());
    assert_eq!(ids(&kept), ids(&history));
}

#[test]
fn a_blank_summary_does_not_cut_history() {
    let history = vec![
        said("u1", "old"),
        request("u2"),
        assistant("a2", "u2", true, json!("stop"), "   "),
        said("u3", "next"),
    ];
    let kept = since_last_summary(history.clone());
    assert_eq!(ids(&kept), ids(&history));
}

#[test]
fn a_summary_without_a_finish_does_not_cut_history() {
    let history = vec![
        said("u1", "old"),
        request("u2"),
        assistant("a2", "u2", true, Value::Null, "## Compaction Summary"),
        said("u3", "next"),
    ];
    let kept = since_last_summary(history.clone());
    assert_eq!(ids(&kept), ids(&history));
}

#[test]
fn an_unanswered_newer_request_falls_back_to_the_older_summary() {
    let history = vec![
        said("u1", "old"),
        request("u2"),
        summary("a2", "u2"),
        said("u3", "more"),
        request("u4"),
        assistant("a4", "u4", true, json!(""), "partial"),
    ];
    let kept = since_last_summary(history);
    assert_eq!(ids(&kept), ["u2", "a2", "u3", "u4", "a4"]);
}

#[test]
fn a_summary_must_follow_its_request() {
    let history = vec![summary("a0", "u1"), request("u1"), said("u2", "next")];
    let kept = since_last_summary(history.clone());
    assert_eq!(ids(&kept), ids(&history));
}

#[test]
fn a_summary_answering_a_plain_message_does_not_cut_history() {
    let history = vec![said("u1", "old"), said("u2", "hello"), summary("a2", "u2")];
    let kept = since_last_summary(history.clone());
    assert_eq!(ids(&kept), ids(&history));
}
