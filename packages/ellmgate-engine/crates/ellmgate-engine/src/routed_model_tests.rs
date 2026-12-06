use serde_json::{Value, json};

use super::*;
use crate::persona_routing::RunMode;
use crate::turn_gate_fixture::ManagedFixture;

fn model(provider: &str, model: &str) -> ModelRef {
    ModelRef {
        provider_id: provider.to_string(),
        model_id: model.to_string(),
    }
}

fn keyword_rule(keyword: &str, provider: &str, model_id: &str, priority: u32) -> Value {
    json!({
        "conditions": [{ "type": "keyword_match", "operator": "matches", "value": keyword }],
        "model": { "providerId": provider, "modelId": model_id },
        "priority": priority
    })
}

fn routed(rules: Vec<Value>) -> Value {
    json!({ "name": "router", "modelStrategy": "routed", "routingRules": rules })
}

fn primary(text: &str) -> RoutingInput<'_> {
    RoutingInput {
        text,
        mode: RunMode::Primary,
    }
}

fn directory_of(fixture: &ManagedFixture) -> String {
    fixture.root.join("project").to_string_lossy().to_string()
}

fn write_managed(fixture: &ManagedFixture, config: &Value) {
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        config.to_string(),
    )
    .expect("managed config");
}

#[test]
fn a_matching_rule_chooses_its_allowed_model() {
    let fixture = ManagedFixture::new("routed-rule-allowed", false);
    let agent = routed(vec![keyword_rule("deploy", "gateway", "haiku", 0)]);
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy now")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn the_lowest_priority_matching_rule_wins() {
    let fixture = ManagedFixture::new("routed-rule-priority", false);
    let agent = routed(vec![
        keyword_rule("deploy", "gateway", "sonnet", 3),
        keyword_rule("deploy", "gateway", "haiku", 1),
    ]);
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy now")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_rule_can_route_only_a_sub_agent_run() {
    let fixture = ManagedFixture::new("routed-rule-subagent", false);
    write_managed(
        &fixture,
        &json!({
                        "provider": { "gateway": { "defaultModel": "sonnet", "models": { "sonnet": {}, "haiku": {} } } }
        }),
    );
    let agent = routed(vec![json!({
        "conditions": [{ "type": "agent_mode", "operator": "eq", "value": "subagent" }],
        "model": { "providerId": "gateway", "modelId": "haiku" },
        "priority": 0
    })]);
    let directory = directory_of(&fixture);
    let child = RoutingInput {
        text: "hello",
        mode: RunMode::Subagent,
    };
    assert_eq!(
        check_routed_turn(&directory, &agent, &child),
        Ok(model("gateway", "haiku"))
    );
    assert_eq!(
        check_routed_turn(&directory, &agent, &primary("hello")),
        Ok(model("gateway", "sonnet"))
    );
}

#[test]
fn a_rule_naming_a_disallowed_model_falls_back_to_the_persona_default() {
    let fixture = ManagedFixture::new("routed-rule-disallowed-persona", false);
    let mut agent = routed(vec![keyword_rule("deploy", "gateway", "opus", 0)]);
    agent["model"] = json!({ "providerId": "gateway", "modelId": "haiku" });
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy now")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_rule_naming_a_disallowed_model_falls_back_to_the_organisation_default() {
    let fixture = ManagedFixture::new("routed-rule-disallowed-org", false);
    write_managed(
        &fixture,
        &json!({
                        "provider": { "gateway": { "defaultModel": "haiku", "models": { "sonnet": {}, "haiku": {} } } }
        }),
    );
    let agent = routed(vec![keyword_rule("deploy", "gateway", "opus", 0)]);
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy now")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_disallowed_persona_default_is_skipped_too() {
    let fixture = ManagedFixture::new("routed-persona-default-disallowed", false);
    write_managed(
        &fixture,
        &json!({
                        "provider": { "gateway": { "defaultModel": "sonnet", "models": { "sonnet": {}, "haiku": {} } } }
        }),
    );
    let mut agent = routed(vec![keyword_rule("deploy", "gateway", "opus", 0)]);
    agent["model"] = json!("bedrock/opus");
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy now")),
        Ok(model("gateway", "sonnet"))
    );
}

#[test]
fn no_matching_rule_uses_the_organisation_default_and_never_the_message_model() {
    let fixture = ManagedFixture::new("routed-no-match", false);
    write_managed(
        &fixture,
        &json!({
                        "provider": { "gateway": { "defaultModel": "sonnet", "models": { "sonnet": {}, "haiku": {} } } }
        }),
    );
    let agent = routed(vec![keyword_rule("deploy", "gateway", "haiku", 0)]);
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("hello")),
        Ok(model("gateway", "sonnet"))
    );
}

#[test]
fn a_bare_rule_model_is_ignored() {
    let fixture = ManagedFixture::new("routed-bare-rule", false);
    write_managed(
        &fixture,
        &json!({
                        "provider": { "gateway": { "defaultModel": "sonnet", "models": { "sonnet": {}, "haiku": {} } } }
        }),
    );
    let agent = routed(vec![keyword_rule("deploy", " ", "haiku", 0)]);
    assert_eq!(
        check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy")),
        Ok(model("gateway", "sonnet"))
    );
}

#[test]
fn nothing_allowed_refuses_the_turn_with_the_agent_model_error() {
    let fixture = ManagedFixture::new("routed-nothing-allowed", false);
    write_managed(&fixture, &json!({ "provider": {} }));
    let agent = routed(vec![keyword_rule("deploy", "gateway", "haiku", 0)]);
    let refusal = check_routed_turn(&directory_of(&fixture), &agent, &primary("deploy"))
        .expect_err("no allowed model must refuse the turn");
    assert!(matches!(refusal, Refusal::AgentModelNotAvailable(_)));
    assert_eq!(refusal.code(), turn_gate::MODEL_NOT_AVAILABLE_CODE);
}

#[tokio::test]
async fn a_refused_routed_turn_publishes_the_session_error() {
    let fixture = ManagedFixture::new("routed-refusal-event", false);
    write_managed(&fixture, &json!({ "provider": {} }));
    let directory = directory_of(&fixture);
    let agent = routed(vec![keyword_rule("deploy", "gateway", "haiku", 0)]);
    let request = RoutingRequest {
        text: String::from("deploy"),
        mode: RunMode::Primary,
    };
    let mut receiver = crate::event_hub::subscribe();
    let error =
        gate_routed_turn(&directory, "ses_routed_refused", &agent, &request).expect_err("refused");
    assert!(matches!(
        turn_gate::refusal_of(&error),
        Some(Refusal::AgentModelNotAvailable(_))
    ));
    let published = std::iter::from_fn(|| receiver.try_recv().ok()).find(|event| {
        event.payload["type"] == "session.turn.failed"
            && event.payload["properties"]["sessionId"] == "ses_routed_refused"
    });
    let published = published.expect("session.turn.failed published");
    assert_eq!(
        published.payload["properties"]["error"]["name"],
        "ModelNotAvailableError"
    );
}

#[test]
fn the_prompt_check_routes_instead_of_checking_the_message_model() {
    let fixture = ManagedFixture::new("routed-prompt-check", false);
    fixture.developer_override(
        &json!({
            "agent": {
                "build": {
                    "modelStrategy": "routed",
                    "routingRules": [keyword_rule("deploy", "gateway", "haiku", 0)]
                }
            }
        })
        .to_string(),
    );
    let directory = directory_of(&fixture);
    let input = json!({
        "agent": "build",
        "model": { "providerId": "gateway", "modelId": "opus" },
        "parts": [{ "type": "text", "text": "deploy" }]
    });
    assert_eq!(turn_gate::check_prompt(&directory, &input), None);
}
