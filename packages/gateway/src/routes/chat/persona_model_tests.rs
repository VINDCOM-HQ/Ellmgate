use serde_json::{Value, json};

use super::*;
use crate::admin::{ModelInfo, PersonaInfo, PersonaModelStrategy};
use crate::ids::{TenantId, UserId};
use crate::routes::chat::ClientMessage;

const PARITY_FIXTURES: &str =
    include_str!("../../../../engine-config-rs/fixtures/persona-routing.parity.json");

fn model(provider_id: &str, model_id: &str) -> ModelInfo {
    ModelInfo {
        provider_id: provider_id.into(),
        model_id: model_id.into(),
    }
}

fn persona_wire(strategy: &str, persona_model: Value, rules: Value) -> PersonaInfo {
    serde_json::from_value(json!({
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "conformance",
        "description": null,
        "mode": "primary",
        "color": null,
        "systemPrompt": "",
        "enabled": true,
        "hidden": false,
        "model": persona_model,
        "modelStrategy": strategy,
        "routingRules": rules,
        "permission": {},
    }))
    .unwrap_or_else(|error| panic!("persona wire must parse: {error}"))
}

fn keyword_rule(keyword: &str, provider_id: &str, model_id: &str, priority: u32) -> Value {
    json!({
        "conditions": [{ "type": "keyword_match", "operator": "matches", "value": keyword }],
        "model": { "providerId": provider_id, "modelId": model_id },
        "priority": priority,
    })
}

fn primary(text: &str) -> RoutingInput<'_> {
    RoutingInput {
        text,
        mode: RunMode::Primary,
    }
}

fn routed(plan: &PersonaModelPlan) -> &RoutedPlan {
    match plan {
        PersonaModelPlan::Routed(routed) => routed,
        other => panic!("expected a routed plan, got {other:?}"),
    }
}

#[test]
fn a_persona_from_an_older_console_without_a_strategy_leaves_the_model_to_the_client() {
    let persona: PersonaInfo = serde_json::from_value(json!({
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "legacy",
        "description": null,
        "mode": null,
        "color": null,
        "systemPrompt": "",
        "enabled": true,
        "hidden": false,
        "model": { "providerId": "openai", "modelId": "gpt-4o" },
        "permission": {},
    }))
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(persona.model_strategy, PersonaModelStrategy::Inherit);
    assert_eq!(
        PersonaModelPlan::of(&persona),
        PersonaModelPlan::ClientChoice
    );
}

#[test]
fn an_unknown_strategy_is_refused_rather_than_read_as_client_choice() {
    let parsed = serde_json::from_value::<PersonaInfo>(json!({
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "odd",
        "description": null,
        "mode": null,
        "color": null,
        "systemPrompt": "",
        "enabled": true,
        "hidden": false,
        "model": null,
        "modelStrategy": "whatever",
        "routingRules": [],
        "permission": {},
    }));
    assert!(parsed.is_err());
}

#[test]
fn inherit_and_user_choice_leave_the_model_to_the_client_even_when_a_model_is_saved() {
    for strategy in ["inherit", "user_choice"] {
        let persona = persona_wire(
            strategy,
            json!({ "providerId": "openai", "modelId": "gpt-4o" }),
            json!([]),
        );
        assert_eq!(
            PersonaModelPlan::of(&persona),
            PersonaModelPlan::ClientChoice,
            "{strategy}"
        );
    }
}

#[test]
fn a_fixed_persona_pins_its_model() {
    let persona = persona_wire(
        "fixed",
        json!({ "providerId": " openai ", "modelId": "gpt-4o" }),
        json!([]),
    );
    assert_eq!(
        PersonaModelPlan::of(&persona),
        PersonaModelPlan::Fixed(model("openai", "gpt-4o"))
    );
}

#[test]
fn a_fixed_persona_without_a_usable_model_leaves_the_model_to_the_client() {
    for saved in [
        Value::Null,
        json!({ "providerId": "", "modelId": "gpt-4o" }),
        json!({ "providerId": "openai", "modelId": "  " }),
    ] {
        let persona = persona_wire("fixed", saved.clone(), json!([]));
        assert_eq!(
            PersonaModelPlan::of(&persona),
            PersonaModelPlan::ClientChoice,
            "{saved}"
        );
    }
}

#[test]
fn a_fixed_model_is_chosen_only_when_the_caller_may_use_it() {
    let fixed = model("openai", "gpt-4o");
    let allowed = [model("anthropic", "claude"), model("openai", "gpt-4o")];
    assert_eq!(
        choose_fixed(&fixed, &allowed),
        Some(ChosenModel {
            model: fixed.clone(),
            source: ModelSource::PersonaFixed,
        })
    );
    assert_eq!(choose_fixed(&fixed, &[model("anthropic", "claude")]), None);
    assert_eq!(choose_fixed(&fixed, &[model("other", "gpt-4o")]), None);
    assert_eq!(choose_fixed(&fixed, &[]), None);
}

#[test]
fn a_routed_persona_prefers_the_matching_rule_model() {
    let persona = persona_wire(
        "routed",
        json!({ "providerId": "openai", "modelId": "small" }),
        json!([keyword_rule("deploy", "openai", "large", 0)]),
    );
    let plan = PersonaModelPlan::of(&persona);
    let allowed = [model("openai", "small"), model("openai", "large")];
    assert_eq!(
        routed(&plan).preferred(&primary("please deploy"), &allowed),
        Some(ChosenModel {
            model: model("openai", "large"),
            source: ModelSource::Rule,
        })
    );
    assert_eq!(
        routed(&plan).preferred(&primary("hello"), &allowed),
        Some(ChosenModel {
            model: model("openai", "small"),
            source: ModelSource::PersonaDefault,
        })
    );
}

#[test]
fn a_routed_rule_model_the_caller_may_not_use_falls_back_to_the_persona_model() {
    let persona = persona_wire(
        "routed",
        json!({ "providerId": "openai", "modelId": "small" }),
        json!([keyword_rule("deploy", "openai", "large", 0)]),
    );
    let plan = PersonaModelPlan::of(&persona);
    assert_eq!(
        routed(&plan).preferred(&primary("deploy"), &[model("openai", "small")]),
        Some(ChosenModel {
            model: model("openai", "small"),
            source: ModelSource::PersonaDefault,
        })
    );
}

#[test]
fn a_routed_persona_with_nothing_allowed_of_its_own_has_no_preference() {
    let persona = persona_wire(
        "routed",
        json!({ "providerId": "openai", "modelId": "small" }),
        json!([keyword_rule("deploy", "openai", "large", 0)]),
    );
    let plan = PersonaModelPlan::of(&persona);
    assert_eq!(
        routed(&plan).preferred(&primary("deploy"), &[model("anthropic", "claude")]),
        None
    );
}

#[test]
fn a_rule_that_cannot_be_read_is_skipped_and_never_matches() {
    let persona = persona_wire(
        "routed",
        Value::Null,
        json!([
            { "conditions": [{ "type": "unknown", "operator": "eq", "value": 1 }], "model": { "providerId": "openai", "modelId": "broken" }, "priority": 0 },
            keyword_rule("deploy", "openai", "large", 1),
        ]),
    );
    let plan = PersonaModelPlan::of(&persona);
    let allowed = [model("openai", "broken"), model("openai", "large")];
    assert_eq!(
        routed(&plan).preferred(&primary("deploy"), &allowed),
        Some(ChosenModel {
            model: model("openai", "large"),
            source: ModelSource::Rule,
        })
    );
}

#[test]
fn a_rule_naming_no_provider_is_never_chosen() {
    let persona = persona_wire(
        "routed",
        Value::Null,
        json!([keyword_rule("deploy", " ", "large", 0)]),
    );
    let plan = PersonaModelPlan::of(&persona);
    assert_eq!(
        routed(&plan).preferred(&primary("deploy"), &[model("", "large")]),
        None
    );
}

#[test]
fn the_organisation_default_is_the_first_allowed_provider_default() {
    let allowed = [
        model("anthropic", "claude"),
        model("openai", "gpt-4o"),
        model("openai", "gpt-4o-mini"),
    ];
    let defaults = [model("vertex", "gemini"), model("openai", "gpt-4o-mini")];
    assert_eq!(
        organisation_default(&allowed, &defaults),
        Some(ChosenModel {
            model: model("openai", "gpt-4o-mini"),
            source: ModelSource::OrganisationDefault,
        })
    );
}

#[test]
fn without_an_allowed_provider_default_the_organisation_default_is_the_first_allowed_model() {
    let allowed = [model("openai", "gpt-4o"), model("anthropic", "claude")];
    assert_eq!(
        organisation_default(&allowed, &[model("vertex", "gemini")]),
        Some(ChosenModel {
            model: model("anthropic", "claude"),
            source: ModelSource::OrganisationDefault,
        })
    );
    assert_eq!(
        organisation_default(&allowed, &[]),
        Some(ChosenModel {
            model: model("anthropic", "claude"),
            source: ModelSource::OrganisationDefault,
        })
    );
}

#[test]
fn nothing_allowed_means_no_organisation_default() {
    assert_eq!(
        organisation_default(&[], &[model("openai", "gpt-4o")]),
        None
    );
}

#[test]
fn the_routing_text_is_the_last_user_message() {
    let messages = vec![
        ClientMessage {
            reasoning_content: None,
            role: "user".into(),
            content: Some("first deploy".into()),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
            remote_image_urls: Vec::new(),
        },
        ClientMessage {
            reasoning_content: None,
            role: "assistant".into(),
            content: Some("ok".into()),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
            remote_image_urls: Vec::new(),
        },
        ClientMessage {
            reasoning_content: None,
            role: "user".into(),
            content: Some("second".into()),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
            remote_image_urls: Vec::new(),
        },
        ClientMessage {
            reasoning_content: None,
            role: "tool".into(),
            content: Some("tool output deploy".into()),
            tool_calls: None,
            tool_call_id: Some("call".into()),
            attachments: Vec::new(),
            remote_image_urls: Vec::new(),
        },
    ];
    assert_eq!(last_user_text(&messages), "second");
    assert_eq!(last_user_text(&[]), "");
}

fn caller(client_type: Option<&str>) -> crate::auth_context::AuthContext {
    crate::auth_context::AuthContext::for_test(
        TenantId::new(uuid::Uuid::from_u128(1)),
        UserId::new(uuid::Uuid::from_u128(2)),
    )
    .with_client_type(client_type)
}

#[test]
fn the_gateway_chooses_persona_models_for_webui_and_integration_callers_only() {
    assert!(gateway_chooses_persona_model(&caller(Some("webui"))));
    assert!(gateway_chooses_persona_model(&caller(None)));
    for engine_client in ["tui", "desktop", "vscode"] {
        assert!(
            !gateway_chooses_persona_model(&caller(Some(engine_client))),
            "{engine_client} runs the engine, which applies the persona model itself"
        );
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureInput {
    text: String,
    agent_mode: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureModel {
    provider_id: String,
    model_id: String,
}

#[derive(serde::Deserialize)]
struct FixtureCase {
    description: String,
    rules: Vec<Value>,
    input: FixtureInput,
    expected: Option<FixtureModel>,
}

#[derive(serde::Deserialize)]
struct FixtureFile {
    cases: Vec<FixtureCase>,
}

fn fixture_mode(name: &str) -> RunMode {
    match name {
        "subagent" => RunMode::Subagent,
        _ => RunMode::Primary,
    }
}

fn rule_models(rules: &[Value]) -> Vec<ModelInfo> {
    rules
        .iter()
        .filter_map(|rule| rule.get("model"))
        .filter_map(|wire| serde_json::from_value::<FixtureModel>(wire.clone()).ok())
        .map(|wire| model(&wire.provider_id, &wire.model_id))
        .collect()
}

#[test]
fn every_shared_parity_fixture_picks_the_same_model_through_the_gateway_path() {
    let fixtures: FixtureFile = serde_json::from_str(PARITY_FIXTURES)
        .unwrap_or_else(|error| panic!("persona-routing.parity.json must parse: {error}"));
    assert!(!fixtures.cases.is_empty());
    let organisation = model("organisation", "default");
    for case in &fixtures.cases {
        let persona = persona_wire("routed", Value::Null, Value::Array(case.rules.clone()));
        let plan = PersonaModelPlan::of(&persona);
        let allowed: Vec<ModelInfo> = rule_models(&case.rules)
            .into_iter()
            .chain(std::iter::once(organisation.clone()))
            .collect();
        let input = RoutingInput {
            text: &case.input.text,
            mode: fixture_mode(&case.input.agent_mode),
        };
        let chosen = routed(&plan)
            .preferred(&input, &allowed)
            .or_else(|| organisation_default(&allowed, std::slice::from_ref(&organisation)));
        let expected = match &case.expected {
            Some(expected) => ChosenModel {
                model: model(&expected.provider_id, &expected.model_id),
                source: ModelSource::Rule,
            },
            None => ChosenModel {
                model: organisation.clone(),
                source: ModelSource::OrganisationDefault,
            },
        };
        assert_eq!(
            chosen,
            Some(expected),
            "fixture case {:?} diverged on the gateway",
            case.description
        );
    }
}

#[test]
fn every_shared_parity_fixture_with_a_rule_model_outside_the_allowed_set_is_never_served() {
    let fixtures: FixtureFile = serde_json::from_str(PARITY_FIXTURES)
        .unwrap_or_else(|error| panic!("persona-routing.parity.json must parse: {error}"));
    let only = model("organisation", "default");
    for case in &fixtures.cases {
        let persona = persona_wire("routed", Value::Null, Value::Array(case.rules.clone()));
        let plan = PersonaModelPlan::of(&persona);
        let input = RoutingInput {
            text: &case.input.text,
            mode: fixture_mode(&case.input.agent_mode),
        };
        let allowed = [only.clone()];
        assert_eq!(
            routed(&plan).preferred(&input, &allowed),
            None,
            "fixture case {:?} served a model the caller may not use",
            case.description
        );
        assert_eq!(
            organisation_default(&allowed, &[]).map(|chosen| chosen.model),
            Some(only.clone())
        );
    }
}
