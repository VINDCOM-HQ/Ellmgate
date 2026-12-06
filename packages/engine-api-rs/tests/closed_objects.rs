use std::path::PathBuf;

use ellmgate_engine_api::block::ToolCallBlock;
use ellmgate_engine_api::tool_metadata::ToolMetadata;
use serde_json::{Value, json};

const OPEN_BY_SPECIFICATION: [&str; 6] = [
    "/components/schemas/ToolCallQueued/properties/input",
    "/components/schemas/ToolCallRunning/properties/input",
    "/components/schemas/ToolCallSucceeded/properties/input",
    "/components/schemas/ToolCallFailed/properties/input",
    "/components/schemas/ToolDescriptor/properties/parameters",
    "/components/schemas/ErrorBody/properties/details",
];

fn contract() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sdk")
        .join("openapi.v1.json");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{} is unreadable: {error}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|error| panic!("openapi.v1.json is not JSON: {error}"))
}

fn open_objects(value: &Value, at: &str, found: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            if map.get("additionalProperties") == Some(&Value::Bool(true))
                || map.contains_key("x-ellmgate-passthrough")
            {
                found.push(at.to_string());
            }
            for (key, child) in map {
                open_objects(child, &format!("{at}/{key}"), found);
            }
        }
        Value::Array(items) => {
            for (index, child) in items.iter().enumerate() {
                open_objects(child, &format!("{at}/{index}"), found);
            }
        }
        _ => {}
    }
}

#[test]
fn only_specification_defined_objects_stay_open() {
    let mut found = Vec::new();
    open_objects(&contract(), "", &mut found);
    let unexpected: Vec<&String> = found
        .iter()
        .filter(|path| !OPEN_BY_SPECIFICATION.contains(&path.as_str()))
        .collect();
    assert!(unexpected.is_empty(), "open objects: {unexpected:?}");
}

#[test]
fn turn_error_details_are_closed() {
    let spec = contract();
    let details = &spec["components"]["schemas"]["TurnError"]["properties"]["details"];
    assert_eq!(
        details["$ref"],
        Value::String(String::from("#/components/schemas/TurnErrorDetails"))
    );
    let open = json!({ "code": "upstream_error", "message": "x", "details": { "metadata": {} } });
    assert!(serde_json::from_value::<ellmgate_engine_api::message::TurnError>(open).is_err());
    let unknown = json!({ "code": "provider error: boom", "message": "x" });
    assert!(serde_json::from_value::<ellmgate_engine_api::message::TurnError>(unknown).is_err());
}

#[test]
fn tool_metadata_is_a_closed_tagged_union() {
    let shell = json!({
        "kind": "shell",
        "output": "ok",
        "exitCode": 0,
        "description": "list",
        "cwd": "/work"
    });
    let parsed: ToolMetadata = serde_json::from_value(shell.clone())
        .unwrap_or_else(|error| panic!("shell metadata decodes: {error}"));
    assert_eq!(serde_json::to_value(&parsed).ok(), Some(shell));

    let extra = json!({ "kind": "grep", "matches": 1, "truncated": false, "loaded": [] });
    assert!(serde_json::from_value::<ToolMetadata>(extra).is_err());

    let unknown = json!({ "kind": "diagnostics" });
    assert!(serde_json::from_value::<ToolMetadata>(unknown).is_err());
}

#[test]
fn a_succeeded_tool_call_carries_typed_metadata() {
    let block = json!({
        "id": "blk_1",
        "sessionId": "ses_1",
        "messageId": "msg_1",
        "order": 0,
        "callId": "call_1",
        "toolName": "task",
        "executor": "engine",
        "progress": {
            "status": "succeeded",
            "input": { "prompt": "go" },
            "output": "done",
            "title": "child",
            "metadata": {
                "kind": "task",
                "sessionId": "ses_child",
                "model": { "providerId": "p", "modelId": "m" }
            },
            "startedAt": "2026-11-17T01:30:00.000Z",
            "endedAt": "2026-11-17T01:30:01.000Z"
        }
    });
    let parsed: ToolCallBlock = serde_json::from_value(block.clone())
        .unwrap_or_else(|error| panic!("tool call decodes: {error}"));
    assert_eq!(serde_json::to_value(&parsed).ok(), Some(block));
}

#[test]
fn every_tool_metadata_kind_has_a_local_fixture() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures");
    let missing: Vec<&str> = ToolMetadata::KINDS
        .iter()
        .copied()
        .filter(|kind| !dir.join(format!("ToolMetadata.{kind}.json")).exists())
        .collect();
    assert!(missing.is_empty(), "no fixture for {missing:?}");
}

#[test]
fn tool_metadata_kinds_equal_the_contract_union() {
    let spec = contract();
    let mut declared: Vec<String> = spec
        .pointer("/components/schemas/ToolMetadata/discriminator/mapping")
        .and_then(Value::as_object)
        .map(|mapping| mapping.keys().cloned().collect())
        .unwrap_or_default();
    declared.sort_unstable();
    let mut actual: Vec<String> = ToolMetadata::KINDS
        .iter()
        .map(|kind| kind.to_string())
        .collect();
    actual.sort_unstable();
    assert_eq!(actual, declared);
}
