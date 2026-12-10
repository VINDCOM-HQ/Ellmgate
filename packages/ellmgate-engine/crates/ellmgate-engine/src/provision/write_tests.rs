use std::path::{Path, PathBuf};

use super::*;
use crate::provision::hmac_verify;
use crate::provision::test_support::{fixture_section, sample_bootstrap, typed};

fn jira_manifest() -> Value {
    json!({
        "apiVersion": "ellmgate.plugin/v1",
        "name": "jira",
        "description": "Jira lookups",
        "tools": [{ "name": "echo", "description": "Echo input", "transform": { "output": "{{input.text}}" } }]
    })
}

fn write_data(dir: &Path, data: &Value, binding: &ConfigBinding) -> Result<(), String> {
    write_all(dir, data, &typed(&data["config"]), binding)
}

fn binding() -> ConfigBinding {
    ConfigBinding {
        deployment_id: String::from("tenant-1"),
        enrollment_id: Some(String::from("44444444-4444-4444-8444-444444444444")),
    }
}

#[test]
fn cached_config_is_bound_to_the_deployment_that_signed_it() {
    assert!(config_bound_to(
        &json!({ "deploymentId": "tenant-1" }),
        "tenant-1"
    ));
    assert!(!config_bound_to(
        &json!({ "tenantId": "tenant-1" }),
        "tenant-1"
    ));
    assert!(!config_bound_to(
        &json!({ "deploymentId": "tenant-2", "tenantId": "tenant-1" }),
        "tenant-1"
    ));
    assert!(!config_bound_to(
        &json!({ "tenantId": "tenant-2" }),
        "tenant-1"
    ));
    assert!(!config_bound_to(&json!({}), "tenant-1"));
}

#[test]
fn cached_config_is_bound_to_the_enrolment_that_wrote_it() {
    let enrolled = json!({ "deploymentId": "tenant-1", "enrollmentId": "44444444-4444-4444-8444-444444444444" });
    assert!(config_enrollment_matches(
        &enrolled,
        Some("44444444-4444-4444-8444-444444444444")
    ));
    assert!(!config_enrollment_matches(
        &enrolled,
        Some("55555555-5555-4555-8555-555555555555")
    ));
    assert!(!config_enrollment_matches(&enrolled, None));
    let unenrolled = json!({ "deploymentId": "tenant-1" });
    assert!(config_enrollment_matches(&unenrolled, None));
    assert!(!config_enrollment_matches(
        &unenrolled,
        Some("44444444-4444-4444-8444-444444444444")
    ));
    assert!(!config_enrollment_matches(
        &json!({ "enrollmentId": 7 }),
        Some("7")
    ));
}

#[test]
fn only_a_directory_holding_engine_written_meta_is_an_engine_cache() {
    let (base, dir) = managed_dir_with_test_key("marker");
    assert!(!is_engine_cache(&dir));
    std::fs::write(dir.join(CONFIG_META_FILE), "{not json").unwrap();
    assert!(!is_engine_cache(&dir));
    std::fs::write(dir.join(CONFIG_META_FILE), r#"{"deploymentId":"tenant-1"}"#).unwrap();
    assert!(!is_engine_cache(&dir));
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        r#"{"bootstrappedAt":1,"tenantId":"tenant-1"}"#,
    )
    .unwrap();
    assert!(!is_engine_cache(&dir));
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        r#"{"bootstrappedAt":1,"deploymentId":"tenant-1"}"#,
    )
    .unwrap();
    assert!(is_engine_cache(&dir));
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    assert!(is_engine_cache(&dir));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_console_confirmation_stamps_the_meta_and_keeps_everything_else() {
    let (base, dir) = managed_dir_with_test_key("confirm-meta");
    assert!(confirm_config_meta(&dir, 5).is_err());
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    let before = read_config_meta(&dir).expect("meta");
    confirm_config_meta(&dir, 42).expect("first confirmation");
    confirm_config_meta(&dir, 99).expect("second confirmation");
    let after = read_config_meta(&dir).expect("meta");
    assert_eq!(after["confirmedAt"], json!(99));
    let without_stamp = |meta: &Value| -> Map<String, Value> {
        meta.as_object()
            .expect("object")
            .iter()
            .filter(|(key, _)| key.as_str() != "confirmedAt")
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect()
    };
    assert_eq!(without_stamp(&after), without_stamp(&before));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_config_refresh_without_a_tenant_ttl_keeps_the_ttl_the_last_bootstrap_wrote() {
    let (base, dir) = managed_dir_with_test_key("refresh-ttl");
    let mut bootstrap = sample_bootstrap();
    bootstrap["tenant"]["configTtlHours"] = json!(1);
    write_data(&dir, &bootstrap, &binding()).unwrap();
    assert_eq!(
        read_config_meta(&dir).expect("meta")["configTtlHours"],
        json!(1)
    );
    let refreshed = json!({
        "tenant": { "id": bootstrap["tenant"]["id"].clone() },
        "config": bootstrap["config"].clone(),
    });
    write_data(&dir, &refreshed, &binding()).unwrap();
    assert_eq!(
        read_config_meta(&dir).expect("meta")["configTtlHours"],
        json!(1),
        "a refresh never puts back a TTL it read before a concurrent bootstrap changed it"
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_signed_config_ttl_reaches_the_cache_on_every_refresh() {
    let (base, dir) = managed_dir_with_test_key("config-ttl");
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    assert_eq!(
        read_config_meta(&dir).expect("meta")["configTtlHours"],
        json!(48)
    );
    let mut config = sample_bootstrap()["config"].clone();
    config["configTtlHours"] = json!(1);
    let refreshed = json!({ "tenant": { "id": "tenant-1" }, "config": config });
    write_data(&dir, &refreshed, &binding()).unwrap();
    assert_eq!(
        read_config_meta(&dir).expect("meta")["configTtlHours"],
        json!(1)
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_signed_config_ttl_wins_over_the_bootstrap_tenant_value() {
    let (base, dir) = managed_dir_with_test_key("config-ttl-bootstrap");
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["configTtlHours"] = json!(6);
    write_data(&dir, &bootstrap, &binding()).unwrap();
    assert_eq!(
        read_config_meta(&dir).expect("meta")["configTtlHours"],
        json!(6)
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_written_metadata_carries_a_device_keyed_mac_that_a_reader_checks() {
    let (base, dir) = managed_dir_with_test_key("meta-mac");
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    let stored: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join(CONFIG_META_FILE)).unwrap())
            .unwrap();
    let mac = stored[META_MAC_FIELD].as_str().expect("mac").to_string();
    let read = read_config_meta(&dir).expect("verified meta");
    assert!(read.get(META_MAC_FIELD).is_none());
    assert_eq!(read["deploymentId"], json!("tenant-1"));
    let body = serde_json::to_string(&read).unwrap();
    assert!(hmac_verify(
        crate::provision::MacPurpose::ConfigMeta,
        &body,
        &mac,
        "device-integrity-key-0000000000000000"
    ));
    confirm_config_meta(&dir, 77).expect("confirmation keeps the meta verifiable");
    assert_eq!(
        read_config_meta(&dir).expect("meta")["confirmedAt"],
        json!(77)
    );
    let mut tampered = stored.as_object().cloned().unwrap();
    tampered.insert("bootstrappedAt".into(), json!(u64::MAX / 2));
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        Value::Object(tampered).to_string(),
    )
    .unwrap();
    assert!(read_config_meta(&dir).is_none());
    assert!(confirm_config_meta(&dir, 78).is_err());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn removing_cached_config_keeps_the_enrolment_and_is_idempotent() {
    let (base, dir) = managed_dir_with_test_key("remove-cache");
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    std::fs::write(dir.join(".enrollment-config"), "{}").unwrap();
    remove_cached_config_in(&dir).unwrap();
    for name in [
        "ellmgate.json",
        "ellmgate.json.sig",
        ".config-meta",
        ".model-pricing",
        "security-config.json",
    ] {
        assert!(!dir.join(name).exists(), "{name}");
    }
    assert!(dir.join(".enrollment-config").exists());
    remove_cached_config_in(&dir).unwrap();
    let _ = std::fs::remove_dir_all(&base);
}

fn managed_dir_with_test_key(label: &str) -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!(
        "ellmgate-provision-{label}-{}-{}",
        std::process::id(),
        clock::now_ms()
    ));
    let dir = base.join("managed");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(crate::local_integrity::TEST_KEY_FILE),
        "device-integrity-key-0000000000000000",
    )
    .unwrap();
    (base, dir)
}

#[test]
fn write_all_fails_and_leaves_the_old_file_when_the_secrets_cannot_be_stored() {
    let (base, dir) = managed_dir_with_test_key("secrets-unavailable");
    std::fs::write(dir.join("ellmgate.json"), "{\"previous\":true}").unwrap();
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["declarativePlugins"] = json!([
        { "manifest": jira_manifest(), "secrets": { "token": "fake-jira-token" }, "allowedHosts": ["jira.example"] }
    ]);
    crate::managed_secrets::make_store_unavailable(true);
    let outcome = write_data(&dir, &bootstrap, &binding());
    crate::managed_secrets::make_store_unavailable(false);
    assert!(outcome.is_err());
    assert_eq!(
        std::fs::read_to_string(dir.join("ellmgate.json")).unwrap(),
        "{\"previous\":true}"
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn write_all_keeps_plugin_secrets_out_of_the_signed_file() {
    let (base, dir) = managed_dir_with_test_key("secrets");
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["declarativePlugins"] = json!([
        { "manifest": jira_manifest(), "secrets": { "token": "fake-jira-token" }, "allowedHosts": ["jira.example"] }
    ]);
    bootstrap["config"]["extensions"] = fixture_section("extensions", json!({}));
    write_data(&dir, &bootstrap, &binding()).unwrap();
    let content = std::fs::read_to_string(dir.join("ellmgate.json")).unwrap();
    assert!(
        !content.contains("fake-jira-token"),
        "plugin secret written to the file"
    );
    let written: serde_json::Value = serde_json::from_str(&content).unwrap();
    assert_eq!(
        written["extensions"],
        fixture_section("extensions", json!({}))
    );
    assert!(written.get("exampleExtension").is_none());
    let signature = std::fs::read_to_string(dir.join("ellmgate.json.sig")).unwrap();
    assert!(hmac_verify(
        crate::provision::MacPurpose::ManagedConfig,
        &content,
        signature.trim(),
        "device-integrity-key-0000000000000000"
    ));
    let merged = crate::managed_secrets::merge(
        serde_json::from_str(&content).unwrap(),
        &crate::managed_secrets::load(),
    );
    assert_eq!(
        merged["declarativePlugins"][0]["secrets"]["token"],
        json!("fake-jira-token")
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn write_all_signs_with_the_device_key_and_never_uses_a_planted_key_file() {
    let (base, dir) = managed_dir_with_test_key("signed");
    std::fs::write(dir.join(".config-key"), "planted-hmac-key").unwrap();
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();

    let content = std::fs::read_to_string(dir.join("ellmgate.json")).unwrap();
    let signature = std::fs::read_to_string(dir.join("ellmgate.json.sig")).unwrap();
    assert!(hmac_verify(
        crate::provision::MacPurpose::ManagedConfig,
        &content,
        signature.trim(),
        "device-integrity-key-0000000000000000"
    ));
    assert!(!hmac_verify(
        crate::provision::MacPurpose::ManagedConfig,
        &content,
        signature.trim(),
        "planted-hmac-key"
    ));
    assert!(!content.contains("$schema"));
    assert!(!content.contains("ellmgate.ai"));

    let parsed: Value = serde_json::from_str(&content).unwrap();
    assert!(parsed["provider"]["amazon-bedrock"].is_object());
    assert!(
        parsed["provider"]["amazon-bedrock"]["options"]
            .get("apiKey")
            .is_none()
    );

    let meta: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join(".config-meta")).unwrap()).unwrap();
    assert_eq!(meta["configTtlHours"], json!(48));
    assert_eq!(meta["tenantId"], json!("tenant-1"));
    assert_eq!(meta["deploymentId"], json!("tenant-1"));
    assert_eq!(
        meta["enrollmentId"],
        json!("44444444-4444-4444-8444-444444444444")
    );
    assert_eq!(
        meta["lastAppliedVersion"],
        json!("2026-07-01T00:00:00.000Z")
    );

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn write_all_without_a_device_key_writes_unsigned_and_removes_a_stale_signature() {
    let (base, dir) = managed_dir_with_test_key("unsigned");
    std::fs::remove_file(dir.join(crate::local_integrity::TEST_KEY_FILE)).unwrap();
    std::fs::write(dir.join("ellmgate.json.sig"), "stale").unwrap();
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    assert!(dir.join("ellmgate.json").exists());
    assert!(!dir.join("ellmgate.json.sig").exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn write_all_never_writes_an_instructions_file_or_key() {
    let (base, dir) = managed_dir_with_test_key("instructions");
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    assert!(!dir.join("managed-instructions.md").exists());
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("ellmgate.json")).unwrap()).unwrap();
    assert!(written.get("instructions").is_none(), "{written}");
    let _ = std::fs::remove_dir_all(&base);
}

fn bootstrap_with_security(security: Value) -> Value {
    let mut bootstrap = sample_bootstrap();
    bootstrap["config"]["security"] = security;
    bootstrap
}

fn blocking_policy() -> Value {
    fixture_section(
        "security",
        json!({ "enabled": true, "secretScanning": { "enabled": true, "action": "block" } }),
    )
}

fn written_config(dir: &Path) -> (String, Value) {
    let content = std::fs::read_to_string(dir.join(CONFIG_FILE)).unwrap();
    let parsed = serde_json::from_str(&content).unwrap();
    (content, parsed)
}

fn bound_to_binding() -> crate::config_trust::Bound {
    let binding = binding();
    crate::config_trust::Bound {
        deployment: Some(binding.deployment_id),
        enrollment: binding.enrollment_id,
    }
}

#[test]
fn the_security_policy_is_written_into_the_signed_config() {
    let (base, dir) = managed_dir_with_test_key("security-signed");
    let policy = blocking_policy();
    write_data(&dir, &bootstrap_with_security(policy.clone()), &binding()).unwrap();
    let (content, written) = written_config(&dir);
    assert_eq!(written["security"], policy);
    let signature = std::fs::read_to_string(dir.join(CONFIG_SIG_FILE)).unwrap();
    assert!(hmac_verify(
        crate::provision::MacPurpose::ManagedConfig,
        &content,
        signature.trim(),
        "device-integrity-key-0000000000000000"
    ));
    assert!(!dir.join(RETIRED_SECURITY_CONFIG_FILE).exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_provisioned_security_policy_reaches_the_effective_config_only_through_verification() {
    let (base, dir) = managed_dir_with_test_key("security-verified");
    let policy = blocking_policy();
    write_data(&dir, &bootstrap_with_security(policy.clone()), &binding()).unwrap();
    let verified = crate::config_get::provisioned_config(&dir, &bound_to_binding()).unwrap();
    let effective = crate::config_get::config_get_with("/nonexistent-ellmgate-project", &verified);
    assert_eq!(effective["security"], policy);
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_weakened_security_policy_without_a_fresh_signature_is_refused() {
    let (base, dir) = managed_dir_with_test_key("security-tampered");
    write_data(
        &dir,
        &bootstrap_with_security(blocking_policy()),
        &binding(),
    )
    .unwrap();
    let (_, mut written) = written_config(&dir);
    written["security"]["secretScanning"]["enabled"] = json!(false);
    written["security"]["allowlist"] = json!(["AKIA"]);
    std::fs::write(
        dir.join(CONFIG_FILE),
        serde_json::to_string_pretty(&written).unwrap(),
    )
    .unwrap();
    assert_eq!(
        crate::config_get::provisioned_config(&dir, &bound_to_binding()),
        Err("signature_mismatch")
    );
    let unverified =
        crate::config_get::config_get_with("/nonexistent-ellmgate-project", &json!({}));
    assert!(unverified.get("security").is_none(), "{unverified}");
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_switched_off_security_policy_is_written_as_switched_off() {
    let (base, dir) = managed_dir_with_test_key("security-disabled");
    let disabled = fixture_section("security", json!({ "enabled": false }));
    write_data(&dir, &bootstrap_with_security(disabled.clone()), &binding()).unwrap();
    let (_, written) = written_config(&dir);
    assert_eq!(written["security"], disabled);
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_retired_unsigned_security_file_is_removed_on_every_write() {
    let (base, dir) = managed_dir_with_test_key("security-retired");
    for bootstrap in [
        bootstrap_with_security(blocking_policy()),
        bootstrap_with_security(fixture_section("security", json!({ "enabled": false }))),
        sample_bootstrap(),
    ] {
        std::fs::write(
            dir.join(RETIRED_SECURITY_CONFIG_FILE),
            "{\"enabled\":false}",
        )
        .unwrap();
        write_data(&dir, &bootstrap, &binding()).unwrap();
        assert!(!dir.join(RETIRED_SECURITY_CONFIG_FILE).exists());
    }
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn without_a_delivered_security_policy_the_signed_config_has_no_security_section() {
    let (base, dir) = managed_dir_with_test_key("security-absent");
    write_data(&dir, &sample_bootstrap(), &binding()).unwrap();
    let (_, written) = written_config(&dir);
    assert!(written.get("security").is_none(), "{written}");
    let _ = std::fs::remove_dir_all(&base);
}
