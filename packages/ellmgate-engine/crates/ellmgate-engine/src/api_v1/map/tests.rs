use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::block::{MessageBlock, ToolCallProgress, ToolExecutor};
use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::tool_metadata::{ShellMetadata, ToolMetadata};
use serde_json::{Value, json};

use super::{block, block_record, message, session};

fn part(kind: &str, extra: Value) -> Value {
    let mut base = json!({
        "id": "bk_01jcz8k3m5n6p7q8r9s0t00001",
        "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
        "messageId": "mg_01jcz8k3m5n6p7q8r9s0t00001",
        "order": 4,
        "type": kind,
    });
    if let (Value::Object(map), Value::Object(more)) = (&mut base, extra) {
        map.extend(more);
    }
    base
}

#[test]
fn every_stored_part_type_maps_to_its_block_type() {
    let cases = [
        ("text", json!({ "text": "hi" }), "text"),
        (
            "reasoning",
            json!({ "text": "hm", "time": { "start": 1 } }),
            "reasoning",
        ),
        (
            "file",
            json!({ "mime": "image/png", "url": "data:x" }),
            "attachment",
        ),
        (
            "tool",
            json!({ "tool": "read", "callId": "c1", "state": { "status": "pending", "input": {}, "raw": "" } }),
            "tool_call",
        ),
        ("step-start", json!({ "snapshot": "abc" }), "step_started"),
        (
            "step-finish",
            json!({ "reason": "stop", "cost": 0, "tokens": { "input": 1, "output": 2, "reasoning": 0, "cache": { "read": 0, "write": 0 } } }),
            "step_finished",
        ),
        (
            "snapshot",
            json!({ "snapshot": "abc" }),
            "workspace_snapshot",
        ),
        (
            "patch",
            json!({ "hash": "abc", "files": ["a.ts"] }),
            "file_changes",
        ),
        ("agent", json!({ "name": "explore" }), "agent_mention"),
        (
            "subtask",
            json!({ "prompt": "p", "description": "d", "agent": "general" }),
            "delegation",
        ),
        (
            "retry",
            json!({ "attempt": 2, "error": { "name": "ProviderRequestFailed", "data": { "message": "x" } }, "time": { "created": 5 } }),
            "retry_attempt",
        ),
        ("compaction", json!({ "auto": true }), "context_compaction"),
        ("mystery", json!({}), "unsupported"),
    ];
    for (kind, extra, expected) in cases {
        let mapped = block::block(&part(kind, extra));
        assert_eq!(mapped.type_name(), expected, "{kind}");
        let encoded = serde_json::to_value(&mapped).expect("encodes");
        assert_eq!(encoded["order"], 4, "{kind}");
        assert_eq!(encoded["type"], expected, "{kind}");
        let decoded = MessageBlock::from_value(encoded).expect("decodes");
        assert_eq!(decoded, mapped, "{kind}");
    }
}

#[test]
fn tool_states_map_to_progress_statuses() {
    let succeeded = block::block(&part(
        "tool",
        json!({ "tool": "bash", "callId": "c1", "state": {
            "status": "completed", "input": { "command": "ls" }, "output": "a",
            "title": "ls", "metadata": { "kind": "task", "sessionId": "sn_child", "model": { "providerId": "p", "modelId": "m" } }, "time": { "start": 1, "end": 2 }
        } }),
    ));
    let MessageBlock::ToolCall(call) = succeeded else {
        panic!("a tool call");
    };
    let ToolCallProgress::Succeeded(done) = call.progress else {
        panic!("succeeded");
    };
    assert_eq!(
        done.metadata
            .as_ref()
            .and_then(|metadata| metadata.child_session_id()),
        Some("sn_child")
    );
    let failed = block::block(&part(
        "tool",
        json!({ "tool": "bash", "callId": "c1", "state": { "status": "error", "input": {}, "error": "boom", "time": { "start": 1, "end": 2 } } }),
    ));
    let MessageBlock::ToolCall(call) = failed else {
        panic!("a tool call");
    };
    assert!(
        matches!(call.progress, ToolCallProgress::Failed(ref failed) if failed.error_message == "boom")
    );
}

fn failed_call(state: Value) -> ellmgate_engine_api::block::ToolCallFailed {
    let failed = block::block(&part(
        "tool",
        json!({ "tool": "webfetch", "callId": "c1", "state": state }),
    ));
    let MessageBlock::ToolCall(call) = failed else {
        panic!("a tool call");
    };
    let ToolCallProgress::Failed(failed) = call.progress else {
        panic!("failed");
    };
    failed
}

fn failed_message(state: Value) -> String {
    failed_call(state).error_message
}

#[test]
fn an_organisation_refusal_shows_people_only_the_plain_text_and_carries_the_detail_apart() {
    let failed = failed_call(json!({
        "status": "error", "input": {}, "error": "Organisation Policy Denial",
        "reason": "Blocked by your organisation's policy.",
        "refusalSource": "organisation",
        "policyDetail": "Your organisation's policy does not allow bash \"rm *\".",
        "failure": "permission_denied", "time": { "start": 1, "end": 2 }
    }));
    assert_eq!(
        failed.error_message,
        "Blocked by your organisation's policy."
    );
    assert_eq!(
        failed.refusal_source,
        Some(ellmgate_engine_api::block::RefusalSource::Organisation)
    );
    assert_eq!(
        failed.policy_detail.as_deref(),
        Some("Your organisation's policy does not allow bash \"rm *\".")
    );
}

#[test]
fn a_stored_refusal_without_a_source_never_shows_its_old_rule_text() {
    for (failure, reason) in [
        (
            "permission_denied",
            "Blocked by your organisation's policy: bash \"rm *\" is not allowed.",
        ),
        (
            "policy_denied",
            "This organisation's web access policy does not permit facebook.com.",
        ),
    ] {
        let failed = failed_call(json!({
            "status": "error", "input": {}, "error": "Organisation Policy Denial",
            "reason": reason, "failure": failure, "time": { "start": 1, "end": 2 }
        }));
        assert_eq!(
            failed.error_message,
            "Blocked by your organisation's policy."
        );
        assert_eq!(failed.refusal_source, None);
        assert_eq!(failed.policy_detail, None);
    }
}

#[test]
fn an_agent_refusal_keeps_its_reason_for_people() {
    assert_eq!(
        failed_message(json!({
            "status": "error", "input": {}, "error": "Organisation Policy Denial",
            "reason": "Blocked by this agent's permissions: edit is not allowed.",
            "refusalSource": "agent",
            "failure": "permission_denied", "time": { "start": 1, "end": 2 }
        })),
        "Blocked by this agent's permissions: edit is not allowed."
    );
    assert_eq!(
        failed_message(json!({
            "status": "error", "input": {},
            "error": "This organisation's web access policy does not permit facebook.com. Do not try to reach it another way.",
            "failure": "error", "time": { "start": 1, "end": 2 }
        })),
        "This organisation's web access policy does not permit facebook.com."
    );
}

#[test]
fn a_replaced_block_round_trips_through_the_stored_record() {
    for (kind, extra) in [
        ("text", json!({ "text": "edited", "synthetic": true })),
        (
            "tool",
            json!({ "tool": "read", "callId": "c1", "state": { "status": "running", "input": { "path": "a" }, "time": { "start": 3 } } }),
        ),
        (
            "file",
            json!({ "mime": "text/plain", "url": "file:///a", "filename": "a" }),
        ),
        (
            "subtask",
            json!({ "prompt": "p", "description": "d", "agent": "general", "model": { "providerId": "a", "modelId": "b" } }),
        ),
    ] {
        let mapped = block::block(&part(kind, extra));
        let record = block_record::block_record(&mapped).expect("replaceable");
        let again = block::block(
            &json!({ "order": 4 })
                .as_object()
                .map(|order| {
                    let mut merged = record.as_object().cloned().unwrap_or_default();
                    merged.extend(order.clone());
                    Value::Object(merged)
                })
                .unwrap_or(record),
        );
        assert_eq!(again, mapped, "{kind}");
    }
}

#[test]
fn messages_carry_order_blocks_and_v1_field_names() {
    let entry = json!({
        "info": {
            "id": "mg_2", "sessionId": "sn_1", "role": "assistant", "order": 2,
            "time": { "created": 10, "completed": 20 }, "parentId": "mg_1",
            "providerId": "anthropic", "modelId": "claude", "mode": "build", "agent": "build",
            "path": { "cwd": "/w", "root": "/w" }, "cost": 0.5,
            "tokens": { "input": 1, "output": 2, "reasoning": 3, "cache": { "read": 4, "write": 5 } },
            "finish": "stop"
        },
        "parts": [part("text", json!({ "text": "hello" }))],
    });
    let mapped = message::with_blocks(&entry);
    let SessionMessage::Assistant(reply) = &mapped else {
        panic!("a reply");
    };
    assert_eq!(reply.order, 2);
    assert_eq!(reply.usage.cache_write_tokens, 5);
    assert_eq!(
        reply.finish_reason,
        Some(ellmgate_engine_api::block::FinishReason::Stop)
    );
    assert_eq!(mapped.blocks().len(), 1);
    let encoded = serde_json::to_value(&mapped).expect("encodes");
    assert_eq!(encoded["parentId"], "mg_1");
}

#[test]
fn sessions_use_workspace_names_and_drop_sharing() {
    let record = json!({
        "id": "sn_1", "projectId": "abc", "directory": "/w", "slug": "s", "title": "t",
        "version": "0.1.0", "parentId": "sn_0", "share": { "url": "x" },
        "time": { "created": 1, "updated": 2, "archived": 3, "compacting": 4 },
        "summary": { "additions": 1, "deletions": 0, "files": 1, "diffs": [{ "file": "a", "before": "", "after": "x", "additions": 1, "deletions": 0 }] },
        "permission": [{ "permission": "bash", "pattern": "git *", "action": "ask" }],
        "revert": { "messageId": "mg_1", "partId": "bk_1", "snapshot": "s1" },
    });
    let mapped = session::session(&record);
    assert_eq!(mapped.workspace_id, "abc");
    assert_eq!(mapped.workspace_path, "/w");
    assert_eq!(mapped.archived_at, Some(Timestamp::from_millis(3)));
    assert_eq!(mapped.compacting_since, Some(Timestamp::from_millis(4)));
    assert_eq!(
        serde_json::to_value(&mapped)
            .ok()
            .and_then(|value| value.get("createdAt").cloned()),
        Some(json!("1970-01-01T00:00:00.001Z"))
    );
    assert_eq!(
        mapped
            .rewind
            .as_ref()
            .map(|rewind| rewind.message_id.as_str()),
        Some("mg_1")
    );
    let encoded = serde_json::to_value(&mapped).expect("encodes");
    assert!(encoded.get("share").is_none());
    assert_eq!(encoded["toolRules"][0]["effect"], "ask");
    assert_eq!(encoded["changeSummary"]["changes"][0]["path"], "a");
}

#[test]
fn every_managed_rule_action_maps_to_a_session_tool_rule_effect() {
    use ellmgate_engine_api::session::ToolRuleEffect;
    let cases = [
        ("allow", Some(ToolRuleEffect::Allow)),
        ("deny", Some(ToolRuleEffect::Deny)),
        ("ask", Some(ToolRuleEffect::Ask)),
        ("ask_allow_session", Some(ToolRuleEffect::Ask)),
        ("askAllowAlways", None),
    ];
    for (action, expected) in cases {
        let rule = json!({ "permission": "edit", "pattern": "*", "action": action });
        assert_eq!(
            session::tool_rule(&rule).map(|rule| rule.effect),
            expected,
            "{action}"
        );
    }
    let rules = json!([
        { "permission": "edit", "pattern": "*", "action": "ask_allow_session" },
        { "permission": "bash", "pattern": "*", "action": "deny" },
    ]);
    let set = session::tool_rules(Some(&rules)).unwrap_or_default();
    assert_eq!(set.len(), 2);
}

#[test]
fn authority_only_policy_rules_are_not_listed_as_agent_tool_rules() {
    let rules = json!([
        { "permission": "bash", "pattern": "git status", "action": "allow" },
        { "permission": "bash", "pattern": "*", "action": "deny", "managed": true, "authorityOnly": true },
    ]);
    let set = session::tool_rules(Some(&rules)).unwrap_or_default();
    assert_eq!(set.len(), 1);
}

#[test]
fn gateway_runs_map_to_the_gateway_executor_and_round_trip() {
    let stored = part(
        "tool",
        json!({ "tool": "web_search", "callId": "c9", "executor": "gateway", "state": {
            "status": "completed", "input": {}, "output": "hits", "title": "web_search",
            "time": { "start": 1, "end": 2 }
        } }),
    );
    let mapped = block::block(&stored);
    let MessageBlock::ToolCall(call) = &mapped else {
        panic!("a tool call");
    };
    assert_eq!(call.executor, ToolExecutor::Gateway);
    let ToolCallProgress::Succeeded(done) = &call.progress else {
        panic!("succeeded");
    };
    assert_eq!(done.metadata, None);
    let record = block_record::block_record(&mapped).unwrap_or(Value::Null);
    assert_eq!(record["executor"], json!("gateway"));
    let MessageBlock::ToolCall(again) = block::block(&record) else {
        panic!("a tool call");
    };
    assert_eq!(again.executor, ToolExecutor::Gateway);
}

#[test]
fn stored_metadata_that_is_not_a_known_tool_variant_is_not_returned() {
    let mapped = block::block(&part(
        "tool",
        json!({ "tool": "bash", "callId": "c1", "state": {
            "status": "completed", "input": {}, "output": "a", "title": "ls",
            "metadata": { "exit": 0, "output": "a" }, "time": { "start": 1, "end": 2 }
        } }),
    ));
    let MessageBlock::ToolCall(call) = mapped else {
        panic!("a tool call");
    };
    assert_eq!(call.executor, ToolExecutor::Engine);
    let ToolCallProgress::Succeeded(done) = call.progress else {
        panic!("succeeded");
    };
    assert_eq!(done.metadata, None);
}

#[test]
fn shell_metadata_is_stored_and_returned_typed() {
    let metadata = ToolMetadata::Shell(ShellMetadata {
        output: String::from("a"),
        exit_code: Some(3),
        description: String::from("list"),
        cwd: String::from("/work"),
    });
    let mapped = block::block(&part(
        "tool",
        json!({ "tool": "bash", "callId": "c1", "state": {
            "status": "error", "input": {}, "error": "exit 3",
            "metadata": metadata, "time": { "start": 1, "end": 2 }
        } }),
    ));
    let MessageBlock::ToolCall(call) = &mapped else {
        panic!("a tool call");
    };
    let ToolCallProgress::Failed(failed) = &call.progress else {
        panic!("failed");
    };
    assert_eq!(failed.metadata.as_ref(), Some(&metadata));
    let record = block_record::block_record(&mapped).unwrap_or(Value::Null);
    assert_eq!(record["state"]["metadata"]["kind"], json!("shell"));
    assert_eq!(record["state"]["metadata"]["exitCode"], json!(3));
}
