use serde_json::{Value, json};

use super::*;

fn user(id: &str) -> Value {
    json!({ "info": { "id": id, "role": "user" }, "parts": [{ "type": "text", "text": id }] })
}

fn assistant(id: &str, summary: bool, parts: Value) -> Value {
    json!({
        "info": { "id": id, "role": "assistant", "summary": summary, "finish": "stop" },
        "parts": parts,
    })
}

fn tool_part(id: &str, tool: &str, output_tokens: i64) -> Value {
    json!({
        "id": id,
        "type": "tool",
        "tool": tool,
        "state": { "status": "completed", "output": "x".repeat((output_tokens * 4) as usize) },
    })
}

fn cleared_tool_part(id: &str) -> Value {
    json!({
        "id": id,
        "type": "tool",
        "tool": "bash",
        "state": { "status": "completed", "output": CLEARED_OUTPUT, "time": { "start": 1, "compacted": 9 } },
    })
}

fn hundred_k() -> TrimPolicy {
    TrimPolicy::for_prompt_budget(100_000)
}

fn cleared_ids(history: &[Value], policy: TrimPolicy) -> Vec<String> {
    outputs_to_clear(history, policy)
        .iter()
        .map(|part| part["id"].as_str().unwrap_or("").to_string())
        .collect()
}

#[test]
fn the_shares_scale_with_the_prompt_budget() {
    assert_eq!(
        TrimPolicy::for_prompt_budget(168_000),
        TrimPolicy {
            retained: 42_000,
            worthwhile: 16_800
        }
    );
    assert_eq!(
        TrimPolicy::for_prompt_budget(6_144),
        TrimPolicy {
            retained: 1_536,
            worthwhile: 614
        }
    );
    assert_eq!(
        TrimPolicy::for_prompt_budget(-5),
        TrimPolicy {
            retained: 0,
            worthwhile: 1
        }
    );
}

#[test]
fn the_latest_turn_is_never_cleared_however_large() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("huge", "bash", 90_000)])),
    ];
    assert!(cleared_ids(&history, hundred_k()).is_empty());
}

#[test]
fn output_within_its_share_is_kept() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("older", "bash", 10_000)])),
        user("u2"),
        assistant("a2", false, json!([tool_part("latest", "bash", 10_000)])),
    ];
    assert!(cleared_ids(&history, hundred_k()).is_empty());
}

#[test]
fn everything_older_than_the_share_is_cleared_newest_first() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("oldest", "bash", 3_000)])),
        user("u2"),
        assistant("a2", false, json!([tool_part("middle", "read", 20_000)])),
        user("u3"),
        assistant("a3", false, json!([tool_part("latest", "bash", 10_000)])),
    ];
    assert_eq!(cleared_ids(&history, hundred_k()), vec!["middle", "oldest"]);
}

#[test]
fn a_reclaim_too_small_to_justify_rewriting_history_is_skipped() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("older", "bash", 8_000)])),
        user("u2"),
        assistant("a2", false, json!([tool_part("middle", "bash", 20_000)])),
        user("u3"),
        assistant("a3", false, json!([])),
    ];
    assert!(cleared_ids(&history, hundred_k()).is_empty());
}

#[test]
fn pinned_tools_are_kept_but_still_use_the_share() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("old-bash", "bash", 15_000)])),
        user("u2"),
        assistant(
            "a2",
            false,
            json!([
                tool_part("skill-body", "skill", 15_000),
                tool_part("delegated", "task", 15_000)
            ]),
        ),
        user("u3"),
        assistant("a3", false, json!([])),
    ];
    assert_eq!(cleared_ids(&history, hundred_k()), vec!["old-bash"]);
}

#[test]
fn already_cleared_output_is_skipped_without_hiding_older_output() {
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([tool_part("ancient", "bash", 30_000)])),
        user("u2"),
        assistant("a2", false, json!([cleared_tool_part("done-before")])),
        user("u3"),
        assistant("a3", false, json!([tool_part("recent", "bash", 20_000)])),
        user("u4"),
        assistant("a4", false, json!([])),
    ];
    assert_eq!(cleared_ids(&history, hundred_k()), vec!["ancient"]);
}

#[test]
fn nothing_before_the_latest_summary_is_considered() {
    let history = vec![
        user("u1"),
        assistant(
            "a1",
            false,
            json!([tool_part("before-summary", "bash", 90_000)]),
        ),
        json!({ "info": { "id": "u2", "role": "user" }, "parts": [{ "type": "compaction", "auto": true }] }),
        assistant("a2", true, json!([{ "type": "text", "text": "summary" }])),
        user("u3"),
        assistant(
            "a3",
            false,
            json!([tool_part("after-summary", "bash", 30_000)]),
        ),
        user("u4"),
        assistant("a4", false, json!([])),
    ];
    assert_eq!(cleared_ids(&history, hundred_k()), vec!["after-summary"]);
}

#[test]
fn unfinished_and_failed_tool_parts_are_left_alone() {
    let running = json!({ "id": "running", "type": "tool", "tool": "bash", "state": { "status": "running" } });
    let failed = json!({ "id": "failed", "type": "tool", "tool": "bash", "state": { "status": "error", "error": "x".repeat(200_000) } });
    let history = vec![
        user("u1"),
        assistant("a1", false, json!([running, failed])),
        user("u2"),
        assistant("a2", false, json!([])),
    ];
    assert!(cleared_ids(&history, TrimPolicy::for_prompt_budget(0)).is_empty());
}

#[test]
fn a_cleared_part_keeps_its_timing_and_records_when_it_was_cleared() {
    let part = json!({
        "id": "p",
        "type": "tool",
        "tool": "bash",
        "state": { "status": "completed", "output": "long", "time": { "start": 1, "end": 2 } },
    });
    let cleared = cleared_part(&part, 999).unwrap_or_default();
    assert_eq!(cleared["state"]["output"], CLEARED_OUTPUT);
    assert_eq!(
        cleared["state"]["time"],
        json!({ "start": 1, "end": 2, "compacted": 999 })
    );
    assert_eq!(cleared["state"]["status"], "completed");
    assert_eq!(
        merge_compacted_time(&Value::Null, 7),
        json!({ "compacted": 7 })
    );
}
