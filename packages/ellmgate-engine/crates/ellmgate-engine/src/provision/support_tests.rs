use ellmgate_engine_config::ManagedConfigV2;
use serde_json::{Value, json};

pub(crate) const MANAGED_CONFIG_FIXTURE: &str =
    include_str!("../../../../../engine-config-rs/fixtures/managed-config.v2.json");
pub(crate) const BOOTSTRAP_FIXTURE: &str =
    include_str!("../../../../../engine-config-rs/fixtures/bootstrap.v2.json");

pub(crate) fn empty_config() -> Value {
    json!({
        "formatVersion": 2,
        "version": "2026-07-01T00:00:00.000Z",
        "toolPermissions": [],
        "approvedModels": [],
        "providerDefaults": [],
        "enabledProviders": [],
        "personas": [],
        "defaultAgents": {},
        "disabledNativeAgents": [],
        "mcpServers": [],
        "declarativePlugins": [],
        "managedSkills": [],
        "commands": [],
        "usageLimits": [],
        "modelPricing": {},
        "extensions": {}
    })
}

pub(crate) fn sample_bootstrap() -> Value {
    let config = crate::config::merge_deep(
        empty_config(),
        json!({
            "toolPermissions": [
                { "permission": "bash", "pattern": "*", "action": "ask" },
                { "permission": "edit", "pattern": "**/secret.txt", "action": "deny" }
            ],
            "approvedModels": [
                {
                    "providerId": "AWS Bedrock",
                    "modelId": "claude-3-sonnet",
                    "reasoning": true
                }
            ],
            "enabledProviders": ["AWS Bedrock", "OpenAI"],
            "gateway": { "url": "https://gateway.example.com" },
            "modelPricing": {
                "AWS Bedrock/claude-3-sonnet": {
                    "inputPerMillion": 3.0, "outputPerMillion": 15.0,
                    "cacheReadPerMillion": 0.3, "cacheWritePerMillion": 3.75
                }
            }
        }),
    );
    json!({
        "tenant": { "id": "tenant-1", "configTtlHours": 48 },
        "user": {
            "id": "33333333-4444-4555-8666-777777777777",
            "entraObjectId": "subject-1",
            "email": "member@example.test",
            "displayName": "Member",
            "enabled": true,
            "roles": []
        },
        "config": config
    })
}

pub(crate) fn fixture_section(key: &str, overrides: Value) -> Value {
    let fixture: Value =
        serde_json::from_str(MANAGED_CONFIG_FIXTURE).unwrap_or_else(|error| panic!("{error}"));
    crate::config::merge_deep(fixture[key].clone(), overrides)
}

pub(crate) fn typed(config: &Value) -> ManagedConfigV2 {
    let merged = crate::config::merge_deep(empty_config(), config.clone());
    serde_json::from_value(merged).unwrap_or_else(|error| panic!("test config: {error}"))
}

pub(crate) fn transform_value(data: &Value) -> Value {
    let config = typed(data.get("config").unwrap_or(&Value::Null));
    super::transform::transform_to_ellmgate_config(&config, super::ELLMGATE_APP_NAME)
}
