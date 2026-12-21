use axum::http::StatusCode;
use serde_json::json;

use super::*;
use crate::enrollment::console_url::ConsoleUrlError;
use crate::provision::CONFIG_META_FILE;

fn failure_of(outcome: Provisioned) -> ProvisionFailure {
    outcome.expect_err("a refusal")
}

#[test]
fn an_invalid_console_url_is_reported_as_such_rather_than_as_missing_or_untrusted() {
    let failure = failure_of(
        configured_console(Err(InvalidAdminConsole::Url(ConsoleUrlError::Userinfo)))
            .expect_err("invalid console"),
    );
    assert_eq!(failure.reason, "invalid-console-url");
    assert_eq!(
        failure.message,
        "The configured admin console URL is not valid (userinfo)."
    );
    let unreadable = failure_of(
        configured_console(Err(InvalidAdminConsole::EnrollmentConfig))
            .expect_err("unreadable enrolment"),
    );
    assert_eq!(unreadable.reason, "invalid-enrollment-config");
    let missing = failure_of(configured_console(Ok(None)).expect_err("missing console"));
    assert_eq!(missing.reason, "no-config");
    let console = AdminConsole::parse("https://Console.Example.com/").expect("console");
    assert_eq!(
        configured_console(Ok(Some(console.clone()))).expect("console"),
        console
    );
}

#[test]
fn provision_counts_reads_arrays_and_the_licence_code() {
    let data = json!({
        "tenant": { "id": "t" },
        "config": {
            "approvedModels": [ {}, {}, {} ],
            "enabledProviders": [ "openai", "anthropic" ]
        }
    });
    assert_eq!(provision_counts(&data), (None, 3, 2));

    let blocked = json!({ "config": { "licenseBlockedReason": "license_suspended", "approvedModels": [ {} ], "enabledProviders": [] } });
    assert_eq!(
        provision_counts(&blocked),
        (Some(LicenseBlockedReason::LicenseSuspended), 1, 0)
    );
    assert_eq!(provision_counts(&json!({ "config": {} })), (None, 0, 0));
}

#[test]
fn a_successful_provisioning_reports_counts_and_never_an_error() {
    let applied = provision_success(None, 4, 2).expect("applied");
    assert_eq!(
        serde_json::to_string(&applied).unwrap(),
        r#"{"licenseBlockedReason":null,"approvedModelCount":4,"enabledProviderCount":2,"cached":false}"#
    );
    let cached = provision_cached().expect("cached");
    assert!(cached.cached);
    let blocked =
        provision_success(Some(LicenseBlockedReason::LicenseExpired), 0, 0).expect("blocked");
    assert_eq!(
        serde_json::to_value(&blocked).unwrap()["licenseBlockedReason"],
        json!("license_expired")
    );
}

#[test]
fn every_refusal_is_a_house_error_with_its_own_status_and_code() {
    let cases = [
        ("unauthenticated", StatusCode::UNAUTHORIZED, "not_signed_in"),
        ("unauthorized", StatusCode::UNAUTHORIZED, "session_expired"),
        (
            "unreachable",
            StatusCode::SERVICE_UNAVAILABLE,
            "console_unavailable",
        ),
        (
            "timeout",
            StatusCode::SERVICE_UNAVAILABLE,
            "console_unavailable",
        ),
        (
            "unavailable",
            StatusCode::SERVICE_UNAVAILABLE,
            "console_unavailable",
        ),
        (
            "server-error",
            StatusCode::BAD_GATEWAY,
            "console_invalid_response",
        ),
        ("no-config", StatusCode::CONFLICT, "console_not_configured"),
        (
            "invalid-machine-policy",
            StatusCode::CONFLICT,
            "machine_policy_invalid",
        ),
        (
            "deployment-mismatch",
            StatusCode::CONFLICT,
            "deployment_mismatch",
        ),
        ("integrity", StatusCode::BAD_GATEWAY, "config_unverified"),
        (
            "config-format-unsupported",
            StatusCode::CONFLICT,
            "engine_update_required",
        ),
        (
            "engine-update-required",
            StatusCode::CONFLICT,
            "engine_update_required",
        ),
        (
            "enrollment-revoked",
            StatusCode::FORBIDDEN,
            "enrollment_revoked",
        ),
        (
            "enrolled-device-required",
            StatusCode::FORBIDDEN,
            "enrolled_device_required",
        ),
    ];
    for (reason, status, code) in cases {
        let error = failure_of(provision_failure("detail", reason)).api_error();
        assert_eq!(error.status(), status, "{reason}");
        assert_eq!(error.code().as_str(), code, "{reason}");
        assert_eq!(
            error.body()["error"]["message"],
            json!(error.code().message()),
            "the message is the code's fixed text, never the failure detail: {reason}"
        );
    }
    let outage = failure_of(provision_failure("down", "unreachable")).api_error();
    assert!(
        outage.body()["error"]["retryAfterSeconds"]
            .as_u64()
            .is_some()
    );
}

#[test]
fn reason_classification_matches_bun() {
    assert_eq!(reason_for_status(401), "unauthorized");
    assert_eq!(reason_for_status(403), "unauthorized");
    assert_eq!(reason_for_status(404), "no-endpoint");
    assert_eq!(reason_for_status(500), "server-error");
    assert_eq!(reason_for_status(502), "server-error");
    assert_eq!(reason_for_status(503), "unavailable");
    assert_eq!(reason_for_status(400), "http-error");
    assert_eq!(reason_for_status(418), "http-error");
}

#[test]
fn service_unavailable_keeps_the_last_signed_config_like_being_offline() {
    assert!(keeps_cached_config("unavailable"));
    assert!(keeps_cached_config("unreachable"));
    assert!(keeps_cached_config("timeout"));
    assert!(!keeps_cached_config("server-error"));
    assert!(!keeps_cached_config("unauthorized"));
    assert!(!keeps_cached_config("integrity"));
}

#[test]
fn a_cached_config_is_served_offline_only_for_the_bound_deployment() {
    let now = 10 * 3_600_000;
    let meta = json!({ "bootstrappedAt": now - 3_600_000, "configTtlHours": 24, "deploymentId": "deployment-a" });
    assert!(cached_meta_is_usable(&meta, Some("deployment-a"), now));
    assert!(!cached_meta_is_usable(&meta, Some("deployment-b"), now));
    assert!(!cached_meta_is_usable(&meta, None, now));
    let stale = json!({ "bootstrappedAt": 0, "configTtlHours": 1, "deploymentId": "deployment-a" });
    assert!(!cached_meta_is_usable(&stale, Some("deployment-a"), now));
    let tenant_only = json!({ "bootstrappedAt": now, "tenantId": "deployment-a" });
    assert!(!cached_meta_is_usable(
        &tenant_only,
        Some("deployment-a"),
        now
    ));
    assert!(!cached_meta_is_usable(
        &json!({ "deploymentId": "deployment-a" }),
        Some("deployment-a"),
        now
    ));
}

#[test]
fn cache_freshness_honours_ttl_and_default() {
    let hour = 3_600_000u64;
    assert!(cache_is_fresh(0, 24, 23 * hour));
    assert!(!cache_is_fresh(0, 24, 25 * hour));
    assert!(cache_is_fresh(0, 0, 23 * hour));
    assert!(!cache_is_fresh(0, 0, 24 * hour + 1));
}

fn recorded(raw: &str) -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(raw).expect("exchange")["response"].clone()
}

#[test]
fn results_match_the_recorded_provisioning_exchanges() {
    let applied = recorded(include_str!(
        "../../../../../sdk/contract/v1/exchanges/applyProvisioning.ok.json"
    ));
    assert_eq!(applied["status"], json!(200));
    assert_eq!(
        serde_json::to_value(provision_success(None, 4, 2).expect("applied")).unwrap(),
        applied["body"]["data"]
    );
    let expired = recorded(include_str!(
        "../../../../../sdk/contract/v1/exchanges/applyProvisioning.license-expired.json"
    ));
    assert_eq!(
        serde_json::to_value(
            provision_success(Some(LicenseBlockedReason::LicenseExpired), 0, 0).expect("blocked")
        )
        .unwrap(),
        expired["body"]["data"]
    );
    let refused = recorded(include_str!(
        "../../../../../sdk/contract/v1/exchanges/refreshProvisioning.unauthenticated.json"
    ));
    let error = failure_of(provision_failure("Not signed in.", "unauthenticated")).api_error();
    assert_eq!(refused["status"], json!(error.status().as_u16()));
    assert_eq!(refused["body"], error.body());
}

#[cfg(feature = "test-clock")]
#[test]
fn moving_the_test_clock_offset_past_the_config_ttl_makes_the_cached_config_stale() {
    let hour = 3_600_000u64;
    let offset = crate::clock::test_offset::tests::OffsetScratch::new("config-ttl");
    offset.write("0");
    let bootstrapped_at = offset.now_ms();
    assert!(cache_is_fresh(bootstrapped_at, 24, offset.now_ms()));
    offset.write(&(25 * hour).to_string());
    assert!(!cache_is_fresh(bootstrapped_at, 24, offset.now_ms()));
    offset.write("0");
    assert!(cache_is_fresh(bootstrapped_at, 24, offset.now_ms()));
}

#[test]
fn an_unsigned_console_confirmation_does_not_restart_the_offline_window() {
    let hour = 3_600_000u64;
    let meta = json!({
        "bootstrappedAt": 0,
        "confirmedAt": 20 * hour,
        "configTtlHours": 24,
        "deploymentId": "deployment-a"
    });
    assert!(!cached_meta_is_usable(
        &meta,
        Some("deployment-a"),
        30 * hour
    ));
    assert!(!cached_meta_is_usable(
        &meta,
        Some("deployment-a"),
        45 * hour
    ));
    let older_confirmation = json!({
        "bootstrappedAt": 20 * hour,
        "confirmedAt": hour,
        "configTtlHours": 24,
        "deploymentId": "deployment-a"
    });
    assert!(cached_meta_is_usable(
        &older_confirmation,
        Some("deployment-a"),
        30 * hour
    ));
}

#[test]
fn conditional_refreshes_require_a_recent_signed_config_for_this_deployment() {
    let signed_at = 3_600_000;
    let interval = 15 * 60_000;
    let meta = json!({
        "bootstrappedAt": signed_at,
        "confirmedAt": signed_at + interval,
        "configTtlHours": 24,
        "deploymentId": "deployment-a"
    });
    let check = |deployment, now| allows_conditional_refresh(&meta, deployment, now);
    assert!(check(Some("deployment-a"), signed_at + interval - 1));
    assert!(!check(Some("deployment-a"), signed_at + interval));
    assert!(!check(Some("deployment-a"), signed_at - 1));
    assert!(!check(Some("other-deployment"), signed_at + 1));
    assert!(!check(None, signed_at + 1));
}

#[test]
fn a_cache_is_stale_without_readable_metadata_or_past_its_ttl() {
    let hour = 3_600_000u64;
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-offline-stale-{}-{}",
        std::process::id(),
        crate::clock::now_ms()
    ));
    std::fs::create_dir_all(&dir).expect("dir");
    std::fs::write(
        dir.join(crate::local_integrity::TEST_KEY_FILE),
        "device-integrity-key-0000000000000000",
    )
    .expect("key");
    assert!(cached_config_is_stale_in(&dir, hour));
    let meta = json!({ "bootstrappedAt": 0, "configTtlHours": 2, "deploymentId": "d" });
    crate::provision::write_meta(&dir, meta.as_object().expect("object")).expect("meta");
    assert!(!cached_config_is_stale_in(&dir, hour));
    assert!(cached_config_is_stale_in(&dir, 2 * hour));
    std::fs::write(dir.join(CONFIG_META_FILE), "not json").expect("meta");
    assert!(cached_config_is_stale_in(&dir, hour));
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

fn signed_meta_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-meta-mac-{label}-{}-{}",
        std::process::id(),
        crate::clock::now_ms()
    ));
    std::fs::create_dir_all(&dir).expect("dir");
    std::fs::write(
        dir.join(crate::local_integrity::TEST_KEY_FILE),
        "device-integrity-key-0000000000000000",
    )
    .expect("key");
    let meta = json!({ "bootstrappedAt": 0, "configTtlHours": 1, "deploymentId": "d" });
    crate::provision::write_meta(&dir, meta.as_object().expect("object")).expect("meta");
    dir
}

fn stored_meta(dir: &std::path::Path) -> serde_json::Map<String, Value> {
    serde_json::from_str::<Value>(
        &std::fs::read_to_string(dir.join(CONFIG_META_FILE)).expect("read"),
    )
    .expect("json")
    .as_object()
    .cloned()
    .expect("object")
}

#[test]
fn a_local_edit_that_extends_the_offline_window_makes_the_cache_stale() {
    let hour = 3_600_000u64;
    let dir = signed_meta_dir("tamper");
    assert!(!cached_config_is_stale_in(&dir, hour / 2));
    let mut tampered = stored_meta(&dir);
    tampered.insert("configTtlHours".into(), json!(8760));
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        Value::Object(tampered).to_string(),
    )
    .expect("tamper");
    assert!(cached_config_is_stale_in(&dir, hour / 2));
    let mut confirmed = stored_meta(&dir);
    confirmed.insert("configTtlHours".into(), json!(1));
    confirmed.insert("confirmedAt".into(), json!(10 * hour));
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        Value::Object(confirmed).to_string(),
    )
    .expect("tamper");
    assert!(cached_config_is_stale_in(&dir, 10 * hour));
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

#[test]
fn metadata_without_its_mac_or_signed_with_another_key_is_stale() {
    let hour = 3_600_000u64;
    let dir = signed_meta_dir("missing-mac");
    let unsigned: serde_json::Map<String, Value> = stored_meta(&dir)
        .into_iter()
        .filter(|(key, _)| key != crate::provision::write::META_MAC_FIELD)
        .collect();
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        Value::Object(unsigned).to_string(),
    )
    .expect("strip");
    assert!(cached_config_is_stale_in(&dir, hour / 2));
    let resigned = signed_meta_dir("other-key");
    std::fs::write(
        resigned.join(crate::local_integrity::TEST_KEY_FILE),
        "another-device-key-11111111111111111",
    )
    .expect("key");
    assert!(cached_config_is_stale_in(&resigned, hour / 2));
    std::fs::remove_file(resigned.join(crate::local_integrity::TEST_KEY_FILE)).expect("key");
    assert!(cached_config_is_stale_in(&resigned, hour / 2));
    std::fs::remove_dir_all(&dir).expect("cleanup");
    std::fs::remove_dir_all(&resigned).expect("cleanup");
}

#[test]
fn metadata_written_without_the_device_key_is_stale() {
    let hour = 3_600_000u64;
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-meta-mac-nokey-{}-{}",
        std::process::id(),
        crate::clock::now_ms()
    ));
    std::fs::create_dir_all(&dir).expect("dir");
    let meta = json!({ "bootstrappedAt": 0, "configTtlHours": 2, "deploymentId": "d" });
    crate::provision::write_meta(&dir, meta.as_object().expect("object")).expect("meta");
    assert!(
        stored_meta(&dir)
            .get(crate::provision::write::META_MAC_FIELD)
            .is_none()
    );
    assert!(cached_config_is_stale_in(&dir, hour / 2));
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

#[test]
fn setting_the_clock_back_before_a_time_already_seen_makes_the_cache_stale() {
    let hour = 3_600_000u64;
    let dir = signed_meta_dir("clock-back");
    let confirmed = json!({
        "bootstrappedAt": 10 * hour,
        "configTtlHours": 4,
        "deploymentId": "d"
    });
    crate::provision::write_meta(&dir, confirmed.as_object().expect("object")).expect("meta");
    assert!(!cached_config_is_stale_in(&dir, 11 * hour));
    assert!(cached_config_is_stale_in(&dir, 9 * hour));
    assert!(!cached_config_is_stale_in(
        &dir,
        10 * hour - super::CLOCK_SKEW_MS / 2
    ));
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

#[test]
fn the_latest_time_seen_survives_a_rewrite_with_older_times_and_only_moves_forward() {
    let hour = 3_600_000u64;
    let dir = signed_meta_dir("high-water");
    let writes = std::sync::Mutex::new(());
    crate::provision::write::record_clock_with_lock(&dir, 20 * hour, &writes).expect("record");
    assert_eq!(
        stored_meta(&dir)[crate::provision::write::CLOCK_HIGH_WATER_FIELD],
        json!(20 * hour)
    );
    let older = json!({ "bootstrappedAt": 5 * hour, "configTtlHours": 100, "deploymentId": "d" });
    crate::provision::write_meta(&dir, older.as_object().expect("object")).expect("meta");
    assert_eq!(
        stored_meta(&dir)[crate::provision::write::CLOCK_HIGH_WATER_FIELD],
        json!(20 * hour)
    );
    assert!(cached_config_is_stale_in(&dir, 6 * hour));
    crate::provision::write::record_clock_with_lock(&dir, 19 * hour, &writes).expect("record");
    assert_eq!(
        stored_meta(&dir)[crate::provision::write::CLOCK_HIGH_WATER_FIELD],
        json!(20 * hour)
    );
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

#[test]
fn a_local_edit_that_lowers_the_latest_time_seen_makes_the_cache_stale() {
    let hour = 3_600_000u64;
    let dir = signed_meta_dir("high-water-edit");
    let writes = std::sync::Mutex::new(());
    crate::provision::write::record_clock_with_lock(&dir, 20 * hour, &writes).expect("record");
    let mut edited = stored_meta(&dir);
    edited.insert(
        crate::provision::write::CLOCK_HIGH_WATER_FIELD.into(),
        json!(0),
    );
    std::fs::write(
        dir.join(CONFIG_META_FILE),
        Value::Object(edited).to_string(),
    )
    .expect("edit");
    assert!(cached_config_is_stale_in(&dir, hour / 2));
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

#[test]
fn config_requests_report_the_engine_config_contract_and_client() {
    let request = crate::provision::with_config_contract(crate::house_headers::house(
        reqwest::Client::new().get("http://127.0.0.1:9/api/v1/device/config"),
    ))
    .build()
    .expect("request builds");
    let contract = request
        .headers()
        .get(crate::provision::CONFIG_CONTRACT_HEADER)
        .and_then(|value| value.to_str().ok());
    assert_eq!(
        contract,
        Some(ellmgate_engine_config::ENGINE_CONTRACT.to_string().as_str())
    );
    let client = request
        .headers()
        .get(ellmgate_engine_api::version::CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(client.contains(ellmgate_product_version::current()));
    assert!(client.starts_with(&crate::heartbeat::reported_agent_type()));
}

#[test]
fn a_config_that_needs_a_newer_engine_reports_engine_update_required() {
    let failure = ProvisionFailure {
        message: String::from(crate::provision::ENGINE_UPDATE_REQUIRED_MESSAGE),
        reason: String::from("engine-update-required"),
    };
    assert_eq!(failure.code(), ErrorCode::EngineUpdateRequired);
    assert!(
        failure
            .message
            .contains("needs a newer version of Ellmgate")
    );
}

#[test]
fn a_device_the_console_does_not_recognise_has_its_own_code_and_names_the_console() {
    let failure = failure_of(provision_failure(
        crate::enrollment::managed::DEVICE_NOT_RECOGNISED_MESSAGE,
        crate::enrollment::managed::DEVICE_NOT_RECOGNISED_REASON,
    ));
    assert_eq!(failure.code(), ErrorCode::DeviceNotRecognised);
    assert_eq!(failure.code().status(), StatusCode::CONFLICT);
    assert!(failure.names_the_console());
    let body = failure
        .api_error_for(Some(String::from("localhost:5000")))
        .body();
    assert_eq!(body["error"]["code"], json!("device_not_recognised"));
    assert_eq!(
        body["error"]["details"]["consoleHost"],
        json!("localhost:5000")
    );
}

#[test]
fn only_enrolment_refusals_name_the_console() {
    for reason in ["deployment-mismatch", "integrity", "enrollment-revoked"] {
        let failure = failure_of(provision_failure("x", reason));
        assert!(failure.names_the_console(), "{reason}");
    }
    for reason in ["unauthorized", "unreachable", "server-error", "no-config"] {
        let failure = failure_of(provision_failure("x", reason));
        assert!(!failure.names_the_console(), "{reason}");
        let body = failure
            .api_error_for(Some(String::from("localhost:5000")))
            .body();
        assert!(body["error"].get("details").is_none(), "{reason}");
    }
}
