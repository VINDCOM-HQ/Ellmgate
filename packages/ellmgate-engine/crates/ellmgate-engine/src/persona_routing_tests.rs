use serde_json::json;

use super::*;

#[test]
fn a_routed_agent_is_recognised_by_its_strategy() {
    assert!(is_routed(&json!({ "modelStrategy": "routed" })));
    assert!(!is_routed(&json!({ "modelStrategy": "fixed" })));
    assert!(!is_routed(&json!({})));
}

#[test]
fn unreadable_rules_are_skipped_and_readable_ones_kept() {
    let agent = json!({
        "modelStrategy": "routed",
        "routingRules": [
            { "conditions": [{ "type": "token_count", "operator": "gt", "value": 1 }],
              "model": { "providerId": "gateway", "modelId": "bad" }, "priority": 0 },
            { "conditions": [{ "type": "message_length", "operator": "gt", "value": 1 }],
              "model": { "providerId": "gateway", "modelId": "good" }, "priority": 1 }
        ]
    });
    let rules = rules_of(&agent);
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].model.model_id, "good");
    assert!(rules_of(&json!({ "modelStrategy": "routed" })).is_empty());
}

#[test]
fn the_routing_text_is_the_text_the_model_receives() {
    let parts = [
        json!({ "type": "text", "text": "fix " }),
        json!({ "type": "text", "text": "/command", "ignored": true }),
        json!({ "type": "file", "mime": "image/png", "url": "data:x" }),
        json!({ "type": "text", "text": "main.rs", "synthetic": true }),
    ];
    assert_eq!(routing_text(&parts), "fix main.rs");
    assert_eq!(routing_text(&[]), "");
}

#[test]
fn a_routing_request_routes_through_the_shared_evaluator() {
    let rules = ellmgate_engine_config::routing::readable_rules(&[json!({
        "conditions": [{ "type": "agent_mode", "operator": "eq", "value": "subagent" }],
        "model": { "providerId": "gateway", "modelId": "small" },
        "priority": 0
    })]);
    let child = RoutingRequest::from_parts(
        &[json!({ "type": "text", "text": "hi" })],
        RunMode::Subagent,
    );
    let parent = RoutingRequest {
        mode: RunMode::Primary,
        ..child.clone()
    };
    assert_eq!(
        route(&rules, &child.input()).map(|model| model.model_id.as_str()),
        Some("small")
    );
    assert_eq!(route(&rules, &parent.input()), None);
}
