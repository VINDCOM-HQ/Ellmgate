use super::*;
use serde_json::json;

#[test]
fn the_operational_log_export_policy_defaults_to_off() {
    assert!(!operational_log_export_from(&json!({})));
    assert!(!operational_log_export_from(
        &json!({ "experimental": { "openTelemetry": true } })
    ));
    assert!(operational_log_export_from(
        &json!({ "experimental": { "operationalLogExport": true } })
    ));
}

#[test]
fn retired_formatter_and_instructions_keys_in_managed_config_are_ignored() {
    let _config_guard = managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root =
        std::env::temp_dir().join(format!("ellmgate-retired-formatter-{}", std::process::id()));
    let managed_dir = root.join("managed");
    let project_dir = root.join("project");
    std::fs::create_dir_all(&managed_dir).unwrap();
    std::fs::create_dir_all(&project_dir).unwrap();
    std::fs::write(
        managed_dir.join("ellmgate.json"),
        json!({
            "instructions": ["managed rule"],
            "formatter": { "prettier": { "command": ["npx", "prettier", "--write", "$FILE"], "extensions": [".ts"] } }
        })
        .to_string(),
    )
    .unwrap();
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed_dir);

    let config = config_get_internal(project_dir.to_str().unwrap());

    drop(managed_scope);
    let _ = std::fs::remove_dir_all(&root);
    assert!(config.get("formatter").is_none());
    assert!(config.get("instructions").is_none());
}

#[test]
fn retired_experimental_keys_in_an_older_managed_config_are_ignored() {
    let _config_guard = managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root = std::env::temp_dir().join(format!(
        "ellmgate-retired-experimental-{}",
        std::process::id()
    ));
    let managed_dir = root.join("managed");
    let project_dir = root.join("project");
    std::fs::create_dir_all(&managed_dir).unwrap();
    std::fs::create_dir_all(&project_dir).unwrap();
    std::fs::write(
        managed_dir.join("ellmgate.json"),
        json!({
            "instructions": ["managed rule"],
            "experimental": {
                "batch_tool": true,
                "mcp_timeout": 30000,
                "primary_tools": ["bash"],
                "disable_paste_summary": true,
                "harness": { "enabled": true, "max_sprints": 9 },
                "continue_loop_on_deny": true,
                "openTelemetry": true
            }
        })
        .to_string(),
    )
    .unwrap();
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed_dir);

    let config = config_get_internal(project_dir.to_str().unwrap());

    drop(managed_scope);
    let _ = std::fs::remove_dir_all(&root);
    assert!(config.get("instructions").is_none());
    assert_eq!(config["experimental"], json!({}));
}

#[test]
fn the_managed_config_signature_is_checked_under_its_own_purpose_label() {
    let key = "test-key";
    let content = "{\"a\":1}";
    let sig =
        crate::provision::hmac_sign(crate::provision::MacPurpose::ManagedConfig, content, key)
            .expect("sign");
    assert!(hmac_verify(content, &sig, key));
    assert!(!hmac_verify(content, &sig, "wrong-key"));
    assert!(!hmac_verify(content, "deadbeef", key));
    let unlabelled =
        ellmgate_local_storage::device_key::unlabelled_mac_hex(key, content).expect("mac");
    assert!(!hmac_verify(content, &unlabelled, key));
    let meta_mac =
        crate::provision::hmac_sign(crate::provision::MacPurpose::ConfigMeta, content, key)
            .expect("sign");
    assert!(!hmac_verify(content, &meta_mac, key));
}

#[test]
fn redaction_strips_api_key_and_flags_presence() {
    let config: Map<String, Value> = serde_json::from_value(json!({
        "provider": {
            "openai": { "options": { "apiKey": "sk-secret", "baseURL": "https://x" } },
            "anthropic": { "options": { "model": "claude" } }
        }
    }))
    .unwrap();
    let redacted = redact_config_api_keys(config);
    let openai = &redacted["provider"]["openai"]["options"];
    assert_eq!(openai.get("apiKey"), None);
    assert_eq!(openai["apiKeyPresent"], Value::Bool(true));
    assert_eq!(openai["baseURL"], json!("https://x"));
    let anthropic = &redacted["provider"]["anthropic"]["options"];
    assert_eq!(anthropic.get("apiKeyPresent"), None);
}

#[test]
fn sanitize_keeps_only_managed_agents() {
    let agents = json!({
        "build": { "managed": true, "model": "x" },
        "adhoc": { "model": "y" }
    });
    let sanitized = sanitize_agents(&agents);
    assert!(sanitized.get("build").is_some());
    assert!(sanitized.get("adhoc").is_none());
}

#[test]
fn the_signed_extension_sections_never_reach_the_effective_config_in_community() {
    let managed = json!({ "extensions": { "orgSearch": { "enabled": true } } });
    let config = config_get_with("/nonexistent-ellmgate-project", &managed);
    assert!(config.get("extensions").is_none());
    assert!(config.get("orgSearch").is_none());
}

#[test]
fn the_effective_security_policy_is_the_managed_section_as_delivered() {
    let section = json!({
        "enabled": true,
        "secretScanning": { "enabled": true, "action": "block" },
        "allowlist": []
    });
    let config = config_get_with(
        "/nonexistent-ellmgate-project",
        &json!({ "security": section.clone() }),
    );
    assert_eq!(config["security"], section);
}

#[test]
fn without_a_managed_security_section_the_effective_config_carries_none() {
    let config = config_get_with("/nonexistent-ellmgate-project", &json!({ "command": {} }));
    assert!(config.get("security").is_none(), "{config}");
}

struct ProvisionedDir(std::path::PathBuf);

impl ProvisionedDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-provisioned-managed-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(
            dir.join(crate::local_integrity::TEST_KEY_FILE),
            "device-integrity-key-0000000000000000",
        )
        .expect("key");
        Self(dir)
    }

    fn write(&self, content: &str, deployment: &str) {
        self.write_meta(
            content,
            json!({ "formatVersion": 2, "deploymentId": deployment, "bootstrappedAt": 1 }),
        );
    }

    fn write_meta(&self, content: &str, meta: Value) {
        std::fs::write(self.0.join("ellmgate.json"), content).expect("config");
        let signature = crate::provision::hmac_sign(
            crate::provision::MacPurpose::ManagedConfig,
            content,
            "device-integrity-key-0000000000000000",
        )
        .expect("sign");
        std::fs::write(self.0.join("ellmgate.json.sig"), signature).expect("sig");
        crate::provision::write_meta(&self.0, meta.as_object().expect("object")).expect("meta");
    }
}

fn trusted(deployment: Option<&str>, enrollment: Option<&str>) -> crate::config_trust::Bound {
    crate::config_trust::Bound {
        deployment: deployment.map(str::to_string),
        enrollment: enrollment.map(str::to_string),
    }
}

fn deployment(id: &str) -> crate::config_trust::Bound {
    trusted(Some(id), None)
}

#[test]
fn provisioned_config_is_served_only_for_the_enrolment_the_anchor_is_bound_to() {
    let dir = ProvisionedDir::new("enrolment-bound");
    let first = "44444444-4444-4444-8444-444444444444";
    let second = "55555555-5555-4555-8555-555555555555";
    dir.write_meta(
        r#"{"model":"provider/model"}"#,
        json!({ "formatVersion": 2, "deploymentId": "deployment-a", "enrollmentId": first, "bootstrappedAt": 1 }),
    );
    assert_eq!(
        provisioned_config(&dir.0, &trusted(Some("deployment-a"), Some(first))),
        Ok(json!({"model":"provider/model"}))
    );
    assert_eq!(
        provisioned_config(&dir.0, &trusted(Some("deployment-a"), Some(second))),
        Err("enrollment_binding")
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err("enrollment_binding")
    );
    dir.write("{}", "deployment-a");
    assert_eq!(
        provisioned_config(&dir.0, &trusted(Some("deployment-a"), Some(first))),
        Err("enrollment_binding")
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Ok(json!({}))
    );
}

impl Drop for ProvisionedDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn provisioned_config_is_served_only_when_signed_and_bound_to_the_trusted_deployment() {
    let dir = ProvisionedDir::new("valid");
    dir.write(r#"{"model":"provider/model"}"#, "deployment-a");
    std::fs::write(
        dir.0.join("ellmgate.jsonc"),
        r#"{"model":"unsigned/local"}"#,
    )
    .expect("jsonc");
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Ok(json!({"model":"provider/model"}))
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-b")),
        Err("deployment_binding")
    );
    assert_eq!(
        provisioned_config(&dir.0, &trusted(None, None)),
        Err("unbound")
    );
}

#[test]
fn unprovisioned_managed_config_from_a_user_writable_location_is_refused() {
    let dir = ProvisionedDir::new("user-writable");
    std::fs::write(
        dir.0.join("ellmgate.json"),
        r#"{"permission":{"bash":"allow"}}"#,
    )
    .expect("config");
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_admin_managed),
        Err("not_administrator_owned")
    );
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_managed_for_tests),
        Ok(json!({"permission":{"bash":"allow"}}))
    );
}

#[test]
fn an_engine_written_cache_in_the_machine_directory_is_never_an_admin_input() {
    let dir = ProvisionedDir::new("machine-engine-cache");
    dir.write(r#"{"permission":{"bash":"allow"}}"#, "deployment-a");
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_managed_for_tests),
        Err("engine_cache")
    );
    std::fs::remove_file(dir.0.join(".config-meta")).expect("remove meta");
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_managed_for_tests),
        Ok(json!({"permission":{"bash":"allow"}}))
    );
}

#[test]
fn unprovisioned_managed_config_with_a_bad_signature_is_refused() {
    let dir = ProvisionedDir::new("unprovisioned-signed");
    dir.write(r#"{"model":"provider/model"}"#, "deployment-a");
    std::fs::remove_file(dir.0.join(".config-meta")).expect("remove meta");
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_managed_for_tests),
        Ok(json!({"model":"provider/model"}))
    );
    std::fs::write(dir.0.join("ellmgate.json"), r#"{"model":"tampered/model"}"#).expect("tamper");
    assert_eq!(
        unprovisioned_config_with(&dir.0, &read_managed_for_tests),
        Err("signature_mismatch")
    );
}

#[test]
fn the_test_managed_directory_override_is_scoped_to_the_test_thread() {
    let dir = std::env::temp_dir().join("ellmgate-test-override-probe");
    let scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let resolved = crate::enrollment::console::managed_dir();
    let recognised = crate::enrollment::console::is_test_managed_dir(&dir);
    let elsewhere = std::thread::spawn(crate::enrollment::console::managed_dir)
        .join()
        .expect("probe thread");
    drop(scope);
    assert_eq!(resolved.as_deref(), Some(dir.as_path()));
    assert!(recognised);
    assert_ne!(elsewhere.as_deref(), Some(dir.as_path()));
    assert_ne!(
        crate::enrollment::console::managed_dir().as_deref(),
        Some(dir.as_path())
    );
}

#[test]
fn provisioned_config_without_a_valid_signature_fails_closed() {
    let dir = ProvisionedDir::new("unsigned");
    dir.write(r#"{"model":"provider/model"}"#, "deployment-a");
    std::fs::write(dir.0.join("ellmgate.json"), r#"{"model":"tampered/model"}"#).expect("tamper");
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err("signature_mismatch")
    );
    std::fs::remove_file(dir.0.join("ellmgate.json.sig")).expect("remove sig");
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err("unsigned")
    );
    std::fs::remove_file(dir.0.join(crate::local_integrity::TEST_KEY_FILE)).expect("remove key");
    assert!(provisioned_config(&dir.0, &deployment("deployment-a")).is_err());
}

pub(super) fn lock_managed_env() -> std::sync::MutexGuard<'static, ()> {
    managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn with_managed_config<T>(contents: &str, name: &str, run: impl FnOnce() -> T) -> T {
    let dir = std::env::temp_dir().join(format!("ellmgate-config-get-managed-test-{name}"));
    std::fs::create_dir_all(&dir).expect("create managed test dir");
    std::fs::write(dir.join("ellmgate.json"), contents).expect("write managed config fixture");
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let result = run();
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
    result
}

#[test]
fn a_cache_written_without_the_v2_format_marker_is_refused() {
    let dir = ProvisionedDir::new("old-format");
    dir.write_meta(
        r#"{"model":"provider/model"}"#,
        json!({ "deploymentId": "deployment-a", "bootstrappedAt": 1 }),
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err(CONFIG_FORMAT_UNSUPPORTED)
    );
    dir.write_meta(
        r#"{"model":"provider/model"}"#,
        json!({ "formatVersion": 1, "deploymentId": "deployment-a", "bootstrappedAt": 1 }),
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err(CONFIG_FORMAT_UNSUPPORTED)
    );
}

#[test]
fn a_cache_that_is_not_a_json_object_is_unreadable() {
    let dir = ProvisionedDir::new("not-json");
    dir.write(
        "// a comment
{\"model\":\"x\"}",
        "deployment-a",
    );
    assert_eq!(
        provisioned_config(&dir.0, &deployment("deployment-a")),
        Err("unreadable")
    );
}
