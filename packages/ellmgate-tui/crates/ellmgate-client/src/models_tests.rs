use super::*;

fn result(json: serde_json::Value) -> ProvisioningResult {
    serde_json::from_value(json).expect("provisioning result")
}

#[test]
fn the_recorded_apply_reply_is_ready_with_its_counts() {
    assert_eq!(
        ProvisionOutcome::from_result(result(serde_json::json!({
            "licenseBlockedReason": null, "approvedModelCount": 4,
            "enabledProviderCount": 2, "cached": false
        }))),
        ProvisionOutcome::Ok {
            models: 4,
            providers: 2
        }
    );
}

#[test]
fn an_engine_refusal_is_a_failure_with_its_code_and_message() {
    let refusal = anyhow::Error::new(EngineError {
        status: 401,
        code: String::from("not_signed_in"),
        message: String::from("Not signed in."),
        details: None,
        retry_after_seconds: None,
    });
    let outcome = ProvisionOutcome::from_refusal(&refusal).expect("refusal");
    assert_eq!(
        outcome,
        ProvisionOutcome::Failed {
            reason: String::from("not_signed_in"),
            message: String::from("Not signed in.")
        }
    );
    assert!(outcome.needs_sign_in());
}

#[test]
fn an_unreachable_engine_is_not_a_provisioning_refusal() {
    let unreachable = anyhow::Error::new(EngineError::transport("applyProvisioning"));
    assert!(ProvisionOutcome::from_refusal(&unreachable).is_none());
    assert!(provision_outcome(Err(unreachable)).is_err());
}

#[test]
fn a_console_outage_does_not_ask_for_sign_in() {
    let outage = ProvisionOutcome::Failed {
        reason: String::from("console_unavailable"),
        message: String::from("down"),
    };
    assert!(!outage.needs_sign_in());
}

#[test]
fn a_licence_block_takes_precedence_over_no_models() {
    assert!(matches!(
        ProvisionOutcome::from_result(result(serde_json::json!({
            "licenseBlockedReason": "license_not_activated", "approvedModelCount": 0,
            "enabledProviderCount": 0, "cached": false
        }))),
        ProvisionOutcome::LicenseBlocked { .. }
    ));
    assert!(matches!(
        ProvisionOutcome::from_result(result(serde_json::json!({
            "licenseBlockedReason": null, "approvedModelCount": 0,
            "enabledProviderCount": 1, "cached": false
        }))),
        ProvisionOutcome::NoModels { .. }
    ));
}

#[test]
fn a_cached_reply_is_cached_even_with_zero_models() {
    assert_eq!(
        ProvisionOutcome::from_result(result(serde_json::json!({
            "licenseBlockedReason": null, "approvedModelCount": 0,
            "enabledProviderCount": 0, "cached": true
        }))),
        ProvisionOutcome::Cached
    );
}

#[test]
fn each_licence_code_shows_its_own_fixed_text() {
    let message = |code: &str| match ProvisionOutcome::from_result(result(serde_json::json!({
        "licenseBlockedReason": code, "approvedModelCount": 3,
        "enabledProviderCount": 1, "cached": false
    }))) {
        ProvisionOutcome::LicenseBlocked { message } => message,
        other => panic!("expected a licence block, got {other:?}"),
    };
    assert!(message("license_not_activated").contains("not activated"));
    assert!(message("license_expired").contains("expired"));
    assert!(message("license_suspended").contains("suspended"));
    assert!(message("license_revoked").contains("revoked"));
}

#[test]
fn a_free_text_licence_reason_is_not_a_provisioning_result() {
    assert!(
        serde_json::from_value::<ProvisioningResult>(serde_json::json!({
            "licenseBlockedReason": "Licence expired.", "approvedModelCount": 0,
            "enabledProviderCount": 0, "cached": false
        }))
        .is_err()
    );
}

#[test]
fn a_policy_that_needs_a_newer_engine_is_an_update_and_not_a_retryable_failure() {
    let body = br#"{"error":{"code":"engine_update_required","message":"Update Ellmgate on this device","status":409}}"#;
    let refusal = crate::client::classify_reply(409, None, body);
    let outcome = provision_outcome(Err(refusal)).expect("an update is an outcome");
    assert_eq!(outcome, ProvisionOutcome::EngineUpdateRequired);
    assert!(!outcome.needs_sign_in());
}

fn refusal_with_console(status: u16, code: &str, console_host: Option<&str>) -> anyhow::Error {
    let details = console_host.map(|host| {
        let mut details = serde_json::Map::new();
        details.insert(
            String::from("consoleHost"),
            serde_json::Value::String(host.to_string()),
        );
        details
    });
    anyhow::Error::new(EngineError {
        status,
        code: code.to_string(),
        message: String::from("engine default text"),
        details,
        retry_after_seconds: None,
    })
}

fn failure_message(outcome: Option<ProvisionOutcome>) -> String {
    match outcome {
        Some(ProvisionOutcome::Failed { message, .. }) => message,
        other => panic!("expected a provisioning failure, got {other:?}"),
    }
}

#[test]
fn a_device_enrolled_with_another_deployment_is_told_so_with_the_console() {
    let outcome = ProvisionOutcome::from_refusal(&refusal_with_console(
        409,
        "deployment_mismatch",
        Some("localhost:5000"),
    ));
    assert_eq!(
        failure_message(outcome),
        "This device is enrolled with a different Ellmgate deployment (localhost:5000). Ask your IT administrator to re-enrol it for this organisation."
    );
}

#[test]
fn a_console_that_does_not_know_the_device_never_asks_for_sign_in_again() {
    let outcome = ProvisionOutcome::from_refusal(&refusal_with_console(
        409,
        "device_not_recognised",
        Some("localhost:5000"),
    ))
    .expect("refusal");
    assert!(!outcome.needs_sign_in());
    assert!(failure_message(Some(outcome)).starts_with(
        "The admin console at localhost:5000 does not recognise this device's enrolment"
    ));
}

#[test]
fn an_unverified_configuration_and_a_revocation_have_their_own_text() {
    assert!(
        failure_message(ProvisionOutcome::from_refusal(&refusal_with_console(
            502,
            "config_unverified",
            Some("localhost:5000"),
        )))
        .contains("from localhost:5000")
    );
    assert_eq!(
        failure_message(ProvisionOutcome::from_refusal(&refusal_with_console(
            403,
            "enrollment_revoked",
            None,
        ))),
        "This device's enrolment was revoked by your administrator. Ask IT to re-enrol it."
    );
    assert_eq!(
        failure_message(ProvisionOutcome::from_refusal(&refusal_with_console(
            500,
            "internal_error",
            Some("localhost:5000"),
        ))),
        "engine default text"
    );
}
