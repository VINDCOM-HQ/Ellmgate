use serde_json::{Value, json};

use super::*;
use crate::provision::ELLMGATE_APP_NAME;
use crate::provision::test_support::{
    MANAGED_CONFIG_FIXTURE, fixture_section, sample_bootstrap, transform_value, typed,
};

fn with_config(config: Value) -> Value {
    json!({ "config": config })
}

fn security(overrides: Value) -> Value {
    with_config(json!({ "security": fixture_section("security", overrides) }))
}

fn fixture() -> ManagedConfigV2 {
    typed(&serde_json::from_str::<Value>(MANAGED_CONFIG_FIXTURE).unwrap())
}

#[test]
fn normalize_provider_id_maps_fireworks_aliases_to_the_models_dev_id() {
    for alias in [
        "fireworks",
        "Fireworks AI",
        "fireworks.ai",
        " FIREWORKS ",
        "fireworks-ai",
    ] {
        assert_eq!(normalize_provider_id(alias), "fireworks-ai", "{alias}");
    }
}

#[test]
fn transform_experimental_carries_only_the_operational_log_export_policy() {
    assert_eq!(
        transform_value(&with_config(json!({})))["experimental"],
        json!({ "operationalLogExport": false })
    );
    let config = security(json!({ "allowOperationalLogExport": true }));
    assert_eq!(
        transform_value(&config)["experimental"],
        json!({ "operationalLogExport": true })
    );
    let retired = security(json!({
        "allowOpenTelemetryExport": true,
        "allowOperationalLogExport": false
    }));
    assert_eq!(
        transform_value(&retired)["experimental"],
        json!({ "operationalLogExport": false })
    );
}

#[test]
fn the_fixture_transforms_into_the_runtime_config() {
    let config = transform_to_ellmgate_config(&fixture(), ELLMGATE_APP_NAME);
    assert_eq!(config["permission"]["read"], json!("allow"));
    assert_eq!(config["permission"]["edit"], json!("ask_allow_session"));
    assert_eq!(
        config["permission"]["bash"],
        json!({ "*": "ask", "git status": "allow" })
    );
    assert_eq!(config["permission"]["webfetch"], json!("ask"));
    let ordered = config["permission_rules"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert!(ordered.iter().all(|rule| rule.get("intent").is_none()));
    assert!(ordered.contains(
        &json!({ "position": 3, "permission": "bash", "pattern": "git status", "action": "allow", "ruleId": "019b0a52-7c00-7a3e-9d41-5b2f8c6e1b04" })
    ));
    assert_eq!(
        config["permission_intents"].as_array().map(Vec::len),
        Some(2)
    );
    assert_eq!(
        config["mcp"]["tickets"],
        json!({
            "type": "remote",
            "url": "https://mcp.example.test/tickets",
            "mcpServerId": "6f1c2a52-6a8e-4c43-9d2f-3f1b8e2a9c01"
        })
    );
    assert_eq!(
        config["command"]["review"],
        json!({ "template": "Review $ARGUMENTS", "agent": "reviewer", "subtask": false })
    );
    assert_eq!(
        config["command"]["explain"],
        json!({ "template": "Explain $1", "description": "Explain a file", "model": "openai/gpt-fixture" })
    );
    assert_eq!(config["agent"]["reviewer"]["managed"], json!(true));
    assert_eq!(config["default_agents"]["tui"], json!("build"));
    assert_eq!(config["disabledNativeAgents"], json!(["plan"]));
    assert_eq!(
        config["declarativePlugins"][0]["allowedHosts"],
        json!(["api.example.test"])
    );
    assert_eq!(
        config["extensions"],
        fixture_section("extensions", json!({}))
    );
    assert!(config.get("exampleExtension").is_none());
}

#[test]
fn a_config_without_extension_sections_carries_an_empty_extensions_object() {
    let config = transform_value(&with_config(json!({})));
    assert_eq!(config["extensions"], json!({}));
}

#[test]
fn every_typed_section_of_the_fixture_reaches_the_runtime_config() {
    let config = transform_to_ellmgate_config(&fixture(), ELLMGATE_APP_NAME);
    assert_eq!(config["compaction"]["threshold"], json!(0.8));
    assert_eq!(config["memoryPolicy"]["digestTokens"], json!(1200));
    assert_eq!(
        config["webSearch"]["blockedCategories"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    assert_eq!(
        config["experimental"],
        json!({ "operationalLogExport": true })
    );
    assert_eq!(config["dlp"], json!({ "redactToolOutputSecrets": true }));
    assert_eq!(config["security"], fixture_section("security", json!({})));
    assert_eq!(
        config["advisor"]["check_categories"],
        json!(["hallucinations", "security_risks"])
    );
    assert!(config["advisor"].get("model").is_none());
    assert_eq!(
        config["sessionExports"]["adminContentAccess"],
        json!("full")
    );
    assert_eq!(config["sessionExports"]["enabled"], json!(true));
    assert_eq!(config["networkProxy"]["bypass"], json!(["corp.example"]));
    assert_eq!(
        config["provider"]["anthropic"]["models"]["claude-sonnet-fixture"]["cost"]["input"],
        json!(3.5)
    );
}

#[test]
fn transform_builds_provider_whitelist_without_provider_options() {
    let config = transform_value(&sample_bootstrap());
    let provider = &config["provider"]["amazon-bedrock"];
    assert_eq!(provider["whitelist"], json!(["claude-3-sonnet"]));
    assert_eq!(provider["options"], json!({}));
    let model = &provider["models"]["claude-3-sonnet"];
    assert_eq!(model["reasoning"], json!(true));
    assert!(model.get("options").is_none());
    assert_eq!(
        model["cost"],
        json!({ "input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75 })
    );
}

#[test]
fn transform_without_a_memory_policy_keeps_compaction_on_and_emits_no_memory_block() {
    let config = transform_value(&sample_bootstrap());
    assert_eq!(config["compaction"], json!({ "auto": true, "prune": true }));
    assert!(config.get("memory").is_none());
}

#[test]
fn transform_emits_the_context_policy_from_a_current_memory_payload() {
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["memory"] = json!({
        "autoCompaction": false,
        "outputPruning": true,
        "compactionThresholdPercent": 70,
        "compactionModel": { "providerId": "openai", "modelId": "gpt-mini" },
        "localSessionRetentionDays": 30
    });
    let config = transform_value(&bootstrap);
    assert_eq!(
        config["compaction"],
        json!({
            "auto": false,
            "prune": true,
            "threshold": 0.7,
            "model": { "providerId": "openai", "modelId": "gpt-mini" }
        })
    );
    assert_eq!(config["memory"], json!({ "session_retention_days": 30 }));
}

#[test]
fn transform_omits_unset_context_policy_values() {
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["memory"] = json!({
        "autoCompaction": true,
        "outputPruning": false,
        "compactionThresholdPercent": null,
        "compactionModel": null,
        "localSessionRetentionDays": null
    });
    let config = transform_value(&bootstrap);
    assert_eq!(
        config["compaction"],
        json!({ "auto": true, "prune": false })
    );
    assert!(config.get("memory").is_none());
}

#[test]
fn transform_drops_a_half_set_compaction_model() {
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["memory"] = json!({
        "autoCompaction": true,
        "outputPruning": true,
        "compactionThresholdPercent": null,
        "compactionModel": { "providerId": "openai", "modelId": "" },
        "localSessionRetentionDays": null
    });
    let config = transform_value(&bootstrap);
    assert!(config["compaction"].get("model").is_none());
}

#[test]
fn transform_normalizes_and_locks_enterprise_fields() {
    let config = transform_value(&sample_bootstrap());
    assert_eq!(
        config["enabled_providers"],
        json!(["amazon-bedrock", "openai"])
    );
    assert_eq!(
        config["gateway"],
        json!({ "url": "https://gateway.example.com", "enabled": true })
    );
    assert_eq!(
        config["enterprise"],
        json!({ "lockdown": true, "appName": "Ellmgate" })
    );
    assert_eq!(config["permission"]["bash"], json!("ask"));
    assert_eq!(
        config["permission"]["edit"],
        json!({ "**/secret.txt": "deny" })
    );
    assert_eq!(config["server"], json!({ "hostname": "127.0.0.1" }));
    for absent in [
        "instructions",
        "share",
        "small_model",
        "default_agent",
        "$schema",
    ] {
        assert!(config.get(absent).is_none(), "{absent} is written");
    }
}

#[test]
fn extensions_stay_in_their_own_typed_section() {
    let data = with_config(json!({
        "extensions": fixture_section("extensions", json!({}))
    }));
    let config = transform_value(&data);
    assert!(config.get("exampleExtension").is_none());
    assert_eq!(
        config["extensions"],
        fixture_section("extensions", json!({}))
    );
}

#[test]
fn a_delivered_network_proxy_is_written_in_canonical_form_without_credentials() {
    let data = with_config(json!({ "networkProxy": {
        "url": "HTTP://Proxy.Corp:8080/",
        "bypass": ["*.corp.example", "corp.example", "10.0.0.0/8"],
        "credentials": { "username": "svc", "password": "fake-proxy-password" },
        "shareCredentialsWithTools": true
    } }));
    let config = transform_value(&data);
    assert_eq!(
        config["networkProxy"],
        json!({
            "url": "http://proxy.corp:8080",
            "bypass": ["corp.example", "10.0.0.0/8"],
            "shareCredentialsWithTools": true
        })
    );
    assert!(!config.to_string().contains("fake-proxy-password"));
}

#[test]
fn delivered_trusted_authorities_are_written_in_canonical_form() {
    let pem = "-----BEGIN CERTIFICATE-----\r\nQUFBQQ==\r\n-----END CERTIFICATE-----";
    let config = transform_value(&with_config(json!({ "trustedCaCertificates": [pem, pem] })));
    assert_eq!(
        config["trustedCaCertificates"],
        json!(["-----BEGIN CERTIFICATE-----\nQUFBQQ==\n-----END CERTIFICATE-----\n"])
    );
    for invalid in [json!(["junk"]), json!([])] {
        let config = transform_value(&with_config(json!({ "trustedCaCertificates": invalid })));
        assert!(config.get("trustedCaCertificates").is_none());
    }
}

#[test]
fn an_absent_or_invalid_network_proxy_is_not_written() {
    for proxy in [
        json!({ "url": "socks5://proxy.corp:1080", "bypass": [] }),
        json!({ "url": "http://proxy.corp", "bypass": ["*"] }),
    ] {
        let config = transform_value(&with_config(json!({ "networkProxy": proxy })));
        assert!(config.get("networkProxy").is_none(), "{proxy}");
    }
    let config = transform_value(&sample_bootstrap());
    assert!(config.get("networkProxy").is_none());
}

#[test]
fn a_delivered_tool_output_redaction_setting_reaches_the_dlp_key() {
    let config = transform_value(&security(json!({ "redactToolOutputSecrets": true })));
    assert_eq!(config["dlp"]["redactToolOutputSecrets"], json!(true));
}

#[test]
fn tool_output_redaction_stays_off_when_absent_or_false() {
    let config = transform_value(&security(json!({ "redactToolOutputSecrets": false })));
    assert_eq!(config["dlp"]["redactToolOutputSecrets"], json!(false));
    let config = transform_value(&with_config(json!({})));
    assert_eq!(config["dlp"]["redactToolOutputSecrets"], json!(false));
}

#[test]
fn the_console_security_policy_reaches_the_runtime_config_with_every_field() {
    let delivered = fixture_section(
        "security",
        json!({ "secretScanning": { "enabled": true, "action": "block" } }),
    );
    let config = transform_value(&with_config(json!({ "security": delivered.clone() })));
    assert_eq!(config["security"], delivered);
}

#[test]
fn the_runtime_security_section_is_the_typed_contract_section() {
    let typed = fixture();
    let config = transform_to_ellmgate_config(&typed, ELLMGATE_APP_NAME);
    let expected = serde_json::to_value(typed.security.as_ref()).unwrap();
    assert_eq!(config["security"], expected);
    let reparsed: ellmgate_engine_config::SecuritySettings =
        serde_json::from_value(config["security"].clone()).unwrap();
    assert_eq!(Some(&reparsed), typed.security.as_ref());
}

#[test]
fn a_switched_off_security_policy_is_kept_so_it_reads_as_off_rather_than_missing() {
    let config = transform_value(&security(json!({ "enabled": false })));
    assert_eq!(config["security"]["enabled"], json!(false));
}

#[test]
fn without_a_delivered_security_policy_no_security_section_is_written() {
    let config = transform_value(&with_config(json!({})));
    assert!(config.get("security").is_none(), "{config}");
}

#[test]
fn an_mcp_server_without_a_url_is_not_written() {
    let data = with_config(json!({ "mcpServers": [
        { "id": "a", "name": "no-url", "transport": "http" },
        { "id": "b", "name": "empty-url", "transport": "http", "url": "" }
    ] }));
    assert_eq!(transform_value(&data)["mcp"], json!({}));
}

#[test]
fn the_runtime_cache_carries_the_logging_block_only_when_the_console_sent_one() {
    let with = transform_to_ellmgate_config(&fixture(), ELLMGATE_APP_NAME);
    assert_eq!(
        with.get(crate::managed_log_level::LOGGING_KEY),
        Some(&json!({
            "level": "info",
            "components": { "engine": "debug", "netproxy": "warn" },
            "debugUntil": "2030-01-01T00:00:00.000Z"
        }))
    );
    let without = ManagedConfigV2 {
        logging: None,
        ..fixture()
    };
    let out = transform_to_ellmgate_config(&without, ELLMGATE_APP_NAME);
    assert!(out.get(crate::managed_log_level::LOGGING_KEY).is_none());
}
