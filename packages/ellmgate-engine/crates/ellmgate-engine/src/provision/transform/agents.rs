use ellmgate_engine_config::{AgentRole, ManagedConfigV2, ModelStrategy, Persona};
use serde_json::{Map, Value, json};

use super::permission::{merge_patterns, merge_with_policy_floor, transform_permission};

pub(in crate::provision) fn runtime_mode(role: AgentRole) -> &'static str {
    match role {
        AgentRole::Primary => "primary",
        AgentRole::Subagent => "subagent",
        AgentRole::Any => "all",
    }
}

fn strategy_name(strategy: ModelStrategy) -> &'static str {
    match strategy {
        ModelStrategy::Inherit => "inherit",
        ModelStrategy::UserChoice => "user_choice",
        ModelStrategy::Fixed => "fixed",
        ModelStrategy::Routed => "routed",
    }
}

fn insert_text(entry: &mut Map<String, Value>, key: &str, value: Option<&String>) {
    if let Some(value) = value.filter(|value| !value.is_empty()) {
        entry.insert(key.into(), Value::String(value.clone()));
    }
}

fn with_harness_narrowing(
    own: Map<String, Value>,
    persona: &Persona,
    delivered: &[String],
) -> Map<String, Value> {
    let Some(harness) = persona.harness.as_ref() else {
        return own;
    };
    crate::harness::rules::narrowing(harness, delivered)
        .into_iter()
        .fold(own, |mut own, (permission, narrowing)| {
            let merged = match own.get(&permission) {
                Some(existing) => merge_patterns(existing, &narrowing),
                None => narrowing,
            };
            own.insert(permission, merged);
            own
        })
}

fn insert_harness(entry: &mut Map<String, Value>, persona: &Persona) {
    if let Some(harness) = persona
        .harness
        .as_ref()
        .and_then(|harness| serde_json::to_value(harness).ok())
    {
        entry.insert("harness".into(), harness);
    }
    if let Some(apps) = persona
        .apps
        .as_ref()
        .and_then(|apps| serde_json::to_value(apps).ok())
    {
        entry.insert(
            crate::harness::availability::PERSONA_APPS_FIELD.into(),
            apps,
        );
    }
}

fn persona_entry(persona: &Persona, policy: &Map<String, Value>, delivered: &[String]) -> Value {
    let mut entry = Map::new();
    entry.insert("prompt".into(), Value::String(persona.prompt.clone()));
    insert_text(&mut entry, "description", persona.description.as_ref());
    insert_text(&mut entry, "specialty", persona.specialty.as_ref());
    entry.insert("mode".into(), json!(runtime_mode(persona.role)));
    let own = with_harness_narrowing(
        transform_permission(&persona.permissions),
        persona,
        delivered,
    );
    entry.insert(
        "permission".into(),
        merge_with_policy_floor(policy, &Value::Object(own)),
    );
    insert_harness(&mut entry, persona);
    insert_text(&mut entry, "color", persona.color.as_ref());
    if let Some(hidden) = persona.hidden {
        entry.insert("hidden".into(), Value::Bool(hidden));
    }
    entry.insert("managed".into(), Value::Bool(true));
    entry.insert(
        "modelStrategy".into(),
        json!(strategy_name(persona.model_strategy)),
    );
    if matches!(
        persona.model_strategy,
        ModelStrategy::Fixed | ModelStrategy::Routed
    ) && let Some(model) = persona.model.as_ref().filter(|model| model.is_filled())
    {
        entry.insert(
            "model".into(),
            json!({ "providerId": model.provider_id, "modelId": model.model_id }),
        );
    }
    if persona.model_strategy == ModelStrategy::Routed {
        entry.insert(
            "routingRules".into(),
            serde_json::to_value(&persona.routing_rules).unwrap_or_else(|_| json!([])),
        );
    }
    Value::Object(entry)
}

pub(in crate::provision) fn persona_agents(
    personas: &[Persona],
    policy: &Map<String, Value>,
) -> Map<String, Value> {
    let delivered = crate::harness::targets::delivered_names(
        personas.iter().map(|persona| persona.name.as_str()),
    );
    personas
        .iter()
        .map(|persona| {
            (
                persona.name.clone(),
                persona_entry(persona, policy, &delivered),
            )
        })
        .collect()
}

pub(super) fn transform_agents(
    config: &ManagedConfigV2,
    policy: &Map<String, Value>,
    out: &mut Map<String, Value>,
) {
    if !config.personas.is_empty() {
        out.insert(
            "agent".into(),
            Value::Object(persona_agents(&config.personas, policy)),
        );
    }
    out.insert(
        "default_agents".into(),
        serde_json::to_value(&config.default_agents).unwrap_or_else(|_| json!({})),
    );
    out.insert(
        "disabledNativeAgents".into(),
        json!(config.disabled_native_agents),
    );
    if let Some(policy) = config.effort_policy {
        out.insert(
            "effortPolicy".into(),
            serde_json::to_value(policy).unwrap_or(Value::Null),
        );
    }
    transform_harness_policy(config, out);
}

fn transform_harness_policy(config: &ManagedConfigV2, out: &mut Map<String, Value>) {
    if !config.agent_availability.is_empty()
        && let Ok(availability) = serde_json::to_value(&config.agent_availability)
    {
        out.insert(
            crate::harness::availability::AGENT_AVAILABILITY_KEY.into(),
            availability,
        );
    }
    if let Some(policy) = config
        .subagent_policy
        .as_ref()
        .and_then(|policy| serde_json::to_value(policy).ok())
    {
        out.insert(crate::harness::limits::SUBAGENT_POLICY_KEY.into(), policy);
    }
    if let Some(policy) = config
        .improvement_policy
        .as_ref()
        .and_then(|policy| serde_json::to_value(policy).ok())
    {
        out.insert(
            crate::improvement::view::IMPROVEMENT_POLICY_KEY.into(),
            policy,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provision::test_support::{MANAGED_CONFIG_FIXTURE, typed};

    fn fixture() -> ManagedConfigV2 {
        let value: Value = serde_json::from_str(MANAGED_CONFIG_FIXTURE).unwrap();
        typed(&value)
    }

    #[test]
    fn personas_become_managed_agents_with_the_policy_floor_applied() {
        let config = fixture();
        let policy = transform_permission(&config.tool_permissions);
        let mut out = Map::new();
        transform_agents(&config, &policy, &mut out);
        let reviewer = &out["agent"]["reviewer"];
        assert_eq!(reviewer["mode"], "primary");
        assert_eq!(reviewer["managed"], true);
        assert_eq!(
            reviewer["model"],
            json!({"providerId": "anthropic", "modelId": "claude-sonnet-fixture"})
        );
        assert_eq!(reviewer["permission"]["edit"], "deny");
        assert_eq!(reviewer["permission"]["read"], "allow");
        assert_eq!(out["agent"]["helper"]["mode"], "all");
        let researcher = &out["agent"]["researcher"];
        assert_eq!(researcher["hidden"], true);
        assert_eq!(
            researcher["routingRules"][0]["model"],
            json!({"providerId": "openai", "modelId": "gpt-fixture"})
        );
        assert_eq!(
            researcher["routingRules"][0]["conditions"][0]["type"],
            "message_length"
        );
        assert!(researcher.get("model").is_none());
    }

    fn persona_with(strategy: &str, model: Value) -> ManagedConfigV2 {
        typed(&json!({
            "personas": [{
                "name": "router",
                "role": "primary",
                "prompt": "Route the work.",
                "modelStrategy": strategy,
                "model": model,
                "routingRules": [{
                    "conditions": [{ "type": "keyword_match", "operator": "matches", "value": "deploy" }],
                    "model": { "providerId": "gateway", "modelId": "large" },
                    "priority": 0
                }],
                "permissions": []
            }]
        }))
    }

    #[test]
    fn a_routed_persona_keeps_its_own_model_as_the_fallback_after_its_rules() {
        let config = persona_with(
            "routed",
            json!({ "providerId": "gateway", "modelId": "small" }),
        );
        let mut out = Map::new();
        transform_agents(&config, &Map::new(), &mut out);
        let router = &out["agent"]["router"];
        assert_eq!(router["modelStrategy"], "routed");
        assert_eq!(
            router["model"],
            json!({ "providerId": "gateway", "modelId": "small" })
        );
        assert_eq!(
            router["routingRules"][0]["model"],
            json!({ "providerId": "gateway", "modelId": "large" })
        );
    }

    #[test]
    fn a_routed_persona_without_a_filled_model_writes_no_model() {
        let config = persona_with("routed", json!({ "providerId": " ", "modelId": "" }));
        let mut out = Map::new();
        transform_agents(&config, &Map::new(), &mut out);
        assert!(out["agent"]["router"].get("model").is_none());
    }

    #[test]
    fn only_fixed_and_routed_personas_carry_a_model() {
        for strategy in ["inherit", "user_choice"] {
            let config = persona_with(
                strategy,
                json!({ "providerId": "gateway", "modelId": "small" }),
            );
            let mut out = Map::new();
            transform_agents(&config, &Map::new(), &mut out);
            assert!(out["agent"]["router"].get("model").is_none(), "{strategy}");
            assert!(
                out["agent"]["router"].get("routingRules").is_none(),
                "{strategy}"
            );
        }
    }

    #[test]
    fn the_managed_agent_controls_reach_the_runtime_config() {
        let config = fixture();
        let mut out = Map::new();
        transform_agents(&config, &Map::new(), &mut out);
        assert_eq!(out["default_agents"]["desktop"], "reviewer");
        assert_eq!(out["default_agents"]["fallback"], "build");
        assert!(out["default_agents"].get("webui").is_none());
        assert_eq!(out["disabledNativeAgents"], json!(["plan"]));
        assert_eq!(
            out["effortPolicy"],
            json!({ "maxEffort": "high", "defaultEffort": "medium", "allowAuto": true })
        );
        assert!(out.get("default_agent").is_none());
    }

    #[test]
    fn no_personas_write_no_agent_block() {
        let config = typed(&json!({}));
        let mut out = Map::new();
        transform_agents(&config, &Map::new(), &mut out);
        assert!(out.get("agent").is_none());
        assert_eq!(out["default_agents"], json!({}));
        assert!(out.get("effortPolicy").is_none());
    }
}

#[cfg(test)]
#[path = "agents_harness_tests.rs"]
mod harness_tests;
