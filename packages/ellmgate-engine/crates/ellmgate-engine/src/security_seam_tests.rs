use serde_json::json;

use super::*;

const AWS_KEY: &str = "AKIA1234567890ABCDEF";

#[test]
fn community_preflight_proceeds_without_scanning_even_on_a_secret() {
    let input = json!({ "parts": [{ "type": "text", "text": format!("key={AWS_KEY}") }] });
    assert_eq!(
        CommunitySecurityHooks.prompt_preflight("/tmp", "ses_1", &input),
        PromptPreflight::Proceed
    );
}

#[test]
fn community_tool_output_is_passed_through_unchanged() {
    let output = format!("export AWS_ACCESS_KEY_ID={AWS_KEY}");
    assert_eq!(
        CommunitySecurityHooks.redact_tool_output(output.clone()),
        output
    );
}

#[test]
fn community_hooks_add_no_memory_rejection_beyond_the_floor() {
    let config = json!({ "security": { "customPatterns": [{ "name": "id", "regex": "ACME", "action": "block" }] } });
    assert_eq!(
        CommunitySecurityHooks.memory_rejection("ACME", &config),
        None
    );
}

#[test]
fn the_floor_rejects_a_credential_and_never_echoes_it() {
    let reason = credential_floor_rejection(&format!("the key is {AWS_KEY}")).unwrap_or_default();
    assert!(
        reason.starts_with("Possible credential in this note: "),
        "{reason}"
    );
    assert!(!reason.contains(AWS_KEY), "{reason}");
}

#[test]
fn the_floor_lets_ordinary_prose_through() {
    assert_eq!(
        credential_floor_rejection("ship the retry fix on friday"),
        None
    );
}

#[test]
fn several_credential_kinds_are_listed_once_each() {
    let text = format!("{AWS_KEY}\n{AWS_KEY}\npassword=hunter2xyz");
    let reason = credential_floor_rejection(&text).unwrap_or_default();
    assert!(
        reason.starts_with("Possible credentials in this note: "),
        "{reason}"
    );
    assert_eq!(reason.matches(", ").count(), 1, "{reason}");
}

#[test]
fn the_memory_rejection_applies_the_floor_before_any_hook() {
    assert!(memory_rejection(&format!("key {AWS_KEY}"), &json!({})).is_some());
    assert_eq!(memory_rejection("plain note", &json!({})), None);
}

#[test]
fn without_an_install_the_community_hooks_answer() {
    let input = json!({ "parts": [{ "type": "text", "text": format!("key={AWS_KEY}") }] });
    assert_eq!(
        hooks().prompt_preflight("/tmp", "ses_1", &input),
        PromptPreflight::Proceed
    );
}

#[test]
fn a_blocked_prompt_answers_the_fixed_dlp_message_with_typed_findings() {
    let block = PreflightBlock::Findings(vec![BlockedFinding {
        kind: String::from("aws_access_key"),
        severity: String::from("critical"),
        line: 3,
        occurrences: 2,
    }]);
    let body = block.api_error().body();
    assert_eq!(body["error"]["code"], "dlp_blocked");
    assert_eq!(
        body["error"]["message"],
        crate::api_errors::ErrorCode::DlpBlocked.message()
    );
    assert_eq!(
        body["error"]["details"],
        serde_json::json!({
            "reason": "findings",
            "findings": [{ "kind": "aws_access_key", "severity": "critical", "line": 3, "occurrences": 2 }]
        })
    );
}

#[test]
fn an_unreadable_policy_blocks_with_its_own_reason_and_no_findings() {
    let body = PreflightBlock::PolicyUnreadable.api_error().body();
    assert_eq!(body["error"]["code"], "dlp_blocked");
    assert_eq!(
        body["error"]["details"],
        serde_json::json!({ "reason": "policy_unreadable" })
    );
}

#[test]
fn a_dlp_refusal_answers_422_with_the_fixed_message_and_never_the_prompt() {
    for block in [
        PreflightBlock::PolicyUnreadable,
        PreflightBlock::Findings(vec![BlockedFinding {
            kind: String::from("aws_access_key"),
            severity: String::from("critical"),
            line: 1,
            occurrences: 1,
        }]),
    ] {
        let error = block.api_error();
        assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        let body = error.body().to_string();
        assert!(body.contains("\"dlp_blocked\""), "{body}");
        assert!(!body.contains(AWS_KEY), "{body}");
    }
}

#[test]
fn a_device_engine_takes_its_security_policy_from_the_managed_config() {
    assert_eq!(policy_source(), PolicySource::ManagedConfig);
}

#[test]
fn the_community_preflight_ignores_a_delivered_blocking_policy() {
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = ellmgate_safe_remove::ScratchDir::new("ellmgate-community-preflight").unwrap();
    std::fs::write(
        dir.path().join("ellmgate.json"),
        r#"{"security":{"enabled":true,"secretScanning":{"enabled":true,"action":"block"}}}"#,
    )
    .unwrap();
    let scope = crate::enrollment::console::ManagedDirScope::enter(dir.path());
    let directory = dir.path().to_string_lossy().into_owned();
    let input = json!({ "parts": [{ "type": "text", "text": format!("key={AWS_KEY}") }] });
    let outcome = CommunitySecurityHooks.prompt_preflight(&directory, "ses_1", &input);
    drop(scope);
    assert_eq!(outcome, PromptPreflight::Proceed);
}
