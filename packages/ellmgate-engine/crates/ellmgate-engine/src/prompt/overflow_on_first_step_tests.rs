use super::*;

fn assistant(id: &str, tokens: Value, finish: Option<&str>, completed: bool) -> Value {
    let mut time = json!({ "created": 1 });
    if completed {
        time["completed"] = json!(2);
    }
    let mut info = json!({ "id": id, "role": "assistant", "tokens": tokens, "time": time });
    if let Some(finish) = finish {
        info["finish"] = json!(finish);
    }
    json!({ "info": info, "parts": [] })
}

fn user(id: &str) -> Value {
    json!({ "info": { "id": id, "role": "user" }, "parts": [] })
}

fn overflowing() -> Value {
    json!({ "input": 150_000, "output": 2_000, "reasoning": 0, "cache": { "read": 0, "write": 0 } })
}

fn limit() -> Value {
    json!({ "context": 128_000, "output": 16_000 })
}

fn history_on_first_step() -> Vec<Value> {
    vec![
        user("msg_u1"),
        assistant("msg_a1", overflowing(), Some("stop"), true),
        user("msg_u2"),
        assistant("msg_a2", zero_tokens(), None, false),
    ]
}

#[test]
fn the_new_empty_reply_is_not_mistaken_for_the_last_finished_turn() {
    let history = history_on_first_step();
    let found = last_finished_assistant(&history, "msg_a2")
        .and_then(|message| message["info"]["id"].as_str());
    assert_eq!(found, Some("msg_a1"));
}

#[test]
fn the_current_reply_counts_once_one_of_its_steps_has_finished() {
    let mut history = history_on_first_step();
    history[3] = assistant("msg_a2", overflowing(), Some("tool-calls"), false);
    let found = last_finished_assistant(&history, "msg_a2")
        .and_then(|message| message["info"]["id"].as_str());
    assert_eq!(found, Some("msg_a2"));
}

#[test]
fn the_clean_overflow_message_appears_on_the_first_step_when_auto_compaction_is_off() {
    let history = history_on_first_step();
    let error = auto_off_overflow_error(&history, "msg_a2", false, true, &limit())
        .expect("the overflow is reported before the request is sent");
    assert_eq!(error["name"], "ContextLimitExceeded");
    assert_eq!(
        error["data"]["message"],
        crate::compaction::overflow_message(false, true)
    );
    let user_disabled = auto_off_overflow_error(&history, "msg_a2", false, false, &limit())
        .expect("a user who turned it off also sees the overflow");
    assert_eq!(
        user_disabled["data"]["message"],
        crate::compaction::overflow_message(false, false)
    );
}

#[test]
fn no_overflow_message_when_auto_compaction_is_on_or_the_last_turn_fits() {
    let history = history_on_first_step();
    assert!(auto_off_overflow_error(&history, "msg_a2", true, false, &limit()).is_none());
    let fits = vec![
        user("msg_u1"),
        assistant(
            "msg_a1",
            json!({ "input": 1_000, "output": 10, "cache": { "read": 0 } }),
            Some("stop"),
            true,
        ),
        user("msg_u2"),
        assistant("msg_a2", zero_tokens(), None, false),
    ];
    assert!(auto_off_overflow_error(&fits, "msg_a2", false, true, &limit()).is_none());
}
