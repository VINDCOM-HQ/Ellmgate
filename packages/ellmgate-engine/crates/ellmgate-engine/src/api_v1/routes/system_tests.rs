use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::settings::{DefaultEffort, EffortLevel, EffortPolicy};
use serde_json::json;

use super::effective_settings;

#[test]
fn effective_settings_carry_only_the_typed_client_fields() {
    let policy = crate::session_export::policy::Policy::disabled();
    let config = json!({
        "model": "anthropic/claude-sonnet-4-6",
        "enterprise": { "lockdown": true, "compactionAutoDisabledByOrganisation": true },
        "provider": { "anthropic": { "options": { "baseURL": "https://example.invalid" } } },
        "sessionExports": policy,
        "effortPolicy": { "maxEffort": "high", "defaultEffort": "auto", "allowAuto": false },
    });
    let settings = effective_settings(&config);
    assert_eq!(
        settings.default_model,
        Some(ModelRef {
            provider_id: String::from("anthropic"),
            model_id: String::from("claude-sonnet-4-6"),
        })
    );
    assert!(settings.compaction.auto_disabled_by_organisation);
    assert_eq!(
        settings.session_exports.map(|policy| policy.enabled),
        Some(false)
    );
    assert_eq!(
        settings.effort_policy,
        Some(EffortPolicy {
            max_effort: EffortLevel::High,
            default_effort: DefaultEffort::Auto,
            allow_auto: false,
        })
    );
    let wire = serde_json::to_value(effective_settings(&config)).unwrap_or_default();
    assert_eq!(
        wire.as_object().map(|fields| fields.len()),
        Some(6),
        "{wire}"
    );
    assert_eq!(wire["logging"], serde_json::Value::Null);
    assert_eq!(
        wire["execution"],
        json!({ "elevated": false, "kinds": [], "effective": "refuse" })
    );
}

#[test]
fn effective_settings_carry_the_managed_log_levels_unchanged() {
    let logging = json!({
        "level": "warn",
        "components": { "engine": "debug", "vscode": "error" },
        "debugUntil": "2030-01-01T00:00:00.000Z"
    });
    let settings = effective_settings(&json!({ "logging": logging }));
    let wire = serde_json::to_value(&settings).unwrap_or_default();
    assert_eq!(wire["logging"], logging);
}

#[test]
fn a_logging_block_outside_the_contract_is_not_reported() {
    let settings = effective_settings(&json!({ "logging": { "level": "trace" } }));
    assert_eq!(settings.logging, None);
}

#[test]
fn a_model_reference_without_a_provider_is_not_a_default_model() {
    let settings = effective_settings(&json!({ "model": "claude" }));
    assert_eq!(settings.default_model, None);
    assert!(!settings.compaction.auto_disabled_by_organisation);
    assert_eq!(settings.session_exports, None);
    assert_eq!(settings.effort_policy, None);
}

#[tokio::test]
async fn the_community_engine_lists_no_device_reports() {
    let axum::Json(body) = super::list_device_reports().await;
    assert_eq!(serde_json::to_value(body).ok(), Some(json!({ "data": [] })));
}
