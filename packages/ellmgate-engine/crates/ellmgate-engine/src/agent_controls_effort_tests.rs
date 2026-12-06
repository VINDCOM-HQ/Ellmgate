use super::*;
use ellmgate_engine_config::DefaultEffort;
use serde_json::json;

fn policy(max_effort: EffortLevel, default_effort: DefaultEffort) -> EffortPolicy {
    EffortPolicy {
        max_effort,
        default_effort,
        allow_auto: true,
    }
}

fn reasoning_model(default: Option<&str>) -> Value {
    match default {
        Some(effort) => json!({ "reasoning": true, "options": { "reasoningEffort": effort } }),
        None => json!({ "reasoning": true, "options": {} }),
    }
}

#[test]
fn a_turn_with_no_effort_uses_the_model_default() {
    let model = reasoning_model(Some("high"));
    assert_eq!(turn_effort(None, None, &model).as_deref(), Some("high"));
    assert_eq!(
        turn_effort(None, Some("  "), &model).as_deref(),
        Some("high")
    );
}

#[test]
fn the_model_default_is_clamped_to_the_effort_policy_ceiling() {
    let model = reasoning_model(Some("high"));
    let capped = policy(EffortLevel::Low, DefaultEffort::Auto);
    assert_eq!(
        turn_effort(Some(&capped), None, &model).as_deref(),
        Some("low")
    );
    let roomy = policy(EffortLevel::Max, DefaultEffort::Auto);
    assert_eq!(
        turn_effort(Some(&roomy), None, &model).as_deref(),
        Some("high")
    );
}

#[test]
fn a_policy_default_effort_wins_over_the_model_default_and_is_clamped() {
    let model = reasoning_model(Some("low"));
    let medium = policy(EffortLevel::Max, DefaultEffort::Medium);
    assert_eq!(
        turn_effort(Some(&medium), None, &model).as_deref(),
        Some("medium")
    );
    let above = EffortPolicy {
        max_effort: EffortLevel::Low,
        default_effort: DefaultEffort::Max,
        allow_auto: false,
    };
    assert_eq!(
        turn_effort(Some(&above), None, &model).as_deref(),
        Some("low")
    );
}

#[test]
fn a_model_default_is_read_from_every_managed_option_shape() {
    for model in [
        json!({ "reasoning": true, "options": { "reasoningEffort": "medium" } }),
        json!({ "reasoning": true, "options": { "reasoning_effort": "medium" } }),
        json!({ "reasoning": true, "options": { "reasoning": { "effort": "medium" } } }),
    ] {
        assert_eq!(turn_effort(None, None, &model).as_deref(), Some("medium"));
    }
}

#[test]
fn no_effort_is_sent_when_the_model_has_no_default_or_does_not_reason() {
    assert_eq!(turn_effort(None, None, &reasoning_model(None)), None);
    let plain = json!({ "options": { "reasoningEffort": "high" } });
    assert_eq!(turn_effort(None, None, &plain), None);
    let medium = policy(EffortLevel::Max, DefaultEffort::Medium);
    assert_eq!(turn_effort(Some(&medium), None, &plain), None);
    assert_eq!(turn_effort(None, None, &Value::Null), None);
}

#[test]
fn a_requested_effort_is_forwarded_in_gateway_vocabulary() {
    let model = reasoning_model(Some("low"));
    for (requested, wire) in [
        ("high", "high"),
        ("max", "xhigh"),
        ("xhigh", "xhigh"),
        ("off", "none"),
        ("minimal", "minimal"),
        ("MEDIUM", "medium"),
        ("thinking", "high"),
    ] {
        assert_eq!(
            turn_effort(None, Some(requested), &model).as_deref(),
            Some(wire),
            "{requested}"
        );
    }
    assert_eq!(turn_effort(None, Some("auto"), &model), None);
    assert_eq!(turn_effort(None, Some("unheard-of"), &model), None);
}
