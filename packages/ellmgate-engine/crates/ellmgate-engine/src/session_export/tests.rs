use serde_json::Value;

use super::bundle::{self, Part};
use super::policy::Policy;
use super::share::{Access, Audience, ExportRequest, envelope, is_uuid, validate_request};

const MANIFEST: &str =
    include_str!("../../../../../platform-core/src/schemas/session-export-fixtures/manifest.json");

fn fixture(file: &str) -> &'static str {
    match file {
        "valid/minimal.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/valid/minimal.json"
        ),
        "valid/full.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/valid/full.json"
        ),
        "invalid/v1-signature.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/v1-signature.json"
        ),
        "invalid/epoch-timestamp.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/epoch-timestamp.json"
        ),
        "invalid/unknown-top-level-key.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/unknown-top-level-key.json"
        ),
        "invalid/unknown-part-key.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/unknown-part-key.json"
        ),
        "invalid/unknown-part-type.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/unknown-part-type.json"
        ),
        "invalid/title-crlf.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/title-crlf.json"
        ),
        "invalid/title-nul.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/title-nul.json"
        ),
        "invalid/title-too-long.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/title-too-long.json"
        ),
        "invalid/bad-tag.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/bad-tag.json"
        ),
        "invalid/absolute-diff-path.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/absolute-diff-path.json"
        ),
        "invalid/traversal-diff-path.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/traversal-diff-path.json"
        ),
        "invalid/stats-mismatch.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/stats-mismatch.json"
        ),
        "invalid/wrong-producer-kind.json" => include_str!(
            "../../../../../platform-core/src/schemas/session-export-fixtures/invalid/wrong-producer-kind.json"
        ),
        other => panic!("fixture {other} is listed in the manifest but not embedded in the test"),
    }
}

fn manifest_entries(kind: &str) -> Vec<Value> {
    let manifest: Value = serde_json::from_str(MANIFEST).expect("manifest parses");
    manifest[kind]
        .as_array()
        .cloned()
        .expect("manifest lists entries")
}

#[test]
fn every_valid_fixture_parses_and_reproduces_its_jcs_bytes_and_digest() {
    let entries = manifest_entries("valid");
    assert!(!entries.is_empty());
    for entry in entries {
        let file = entry["file"].as_str().expect("file");
        let raw = fixture(file);
        let parsed = bundle::parse(raw.as_bytes())
            .unwrap_or_else(|error| panic!("{file} must parse: {error}"));
        let canonical = bundle::canonical(&parsed).expect("canonicalises");
        assert_eq!(canonical.text, raw, "{file} canonical bytes differ");
        assert_eq!(
            super::jcs::sha256_hex(&canonical.text),
            entry["sha256"].as_str().expect("sha256"),
            "{file} digest differs"
        );
    }
}

#[test]
fn every_invalid_fixture_is_rejected() {
    let entries = manifest_entries("invalid");
    assert_eq!(entries.len(), 13);
    for entry in entries {
        let file = entry["file"].as_str().expect("file");
        assert!(
            bundle::parse(fixture(file).as_bytes()).is_err(),
            "{file} must be rejected ({})",
            entry["reason"]
        );
    }
}

#[test]
fn the_full_fixture_round_trips_every_part_kind() {
    let parsed = bundle::parse(fixture("valid/full.json").as_bytes()).expect("parses");
    let kinds: Vec<&str> = parsed
        .messages
        .iter()
        .flat_map(|message| message.parts.iter())
        .map(|part| match part {
            Part::Text { .. } => "text",
            Part::Reasoning { .. } => "reasoning",
            Part::Tool { .. } => "tool",
            Part::Diff { .. } => "diff",
            Part::AttachmentOmitted { .. } => "attachment_omitted",
        })
        .collect();
    for kind in ["text", "reasoning", "tool", "diff", "attachment_omitted"] {
        assert!(kinds.contains(&kind), "{kind} missing");
    }
}

#[test]
fn byte_limits_are_measured_in_utf8_bytes() {
    let mut parsed = bundle::parse(fixture("valid/full.json").as_bytes()).expect("parses");
    if let Some(Part::Tool { output, .. }) = parsed.messages[1].parts.get_mut(1) {
        *output = "é".repeat(32_769);
    }
    assert!(bundle::validate(&parsed).is_err());
}

#[test]
fn title_length_counts_utf16_units_like_the_console() {
    assert!(bundle::is_valid_title(&"✓".repeat(200)));
    assert!(!bundle::is_valid_title(&"😀".repeat(101)));
    assert!(!bundle::is_valid_title(""));
    assert!(!bundle::is_valid_title("a\u{7f}b"));
}

#[test]
fn relative_path_rules_match_the_schema() {
    assert!(bundle::is_relative_safe_path("src/a.ts"));
    assert!(!bundle::is_relative_safe_path("C:\\x"));
    assert!(!bundle::is_relative_safe_path("\\\\server\\share"));
    assert!(!bundle::is_relative_safe_path("a/../../b"));
    assert!(!bundle::is_relative_safe_path("a\nb"));
    assert!(!bundle::is_relative_safe_path("/etc/passwd"));
}

#[test]
fn tag_rules_match_the_schema() {
    assert!(bundle::is_valid_tag("auth-refactor"));
    assert!(bundle::is_valid_tag("a"));
    assert!(!bundle::is_valid_tag("-lead"));
    assert!(!bundle::is_valid_tag("Upper"));
    assert!(!bundle::is_valid_tag(&"a".repeat(65)));
}

fn enabled_policy() -> Policy {
    Policy {
        enabled: true,
        allowed_purposes: vec![
            super::policy::Purpose::Colleague,
            super::policy::Purpose::Support,
        ],
        ..Policy::disabled()
    }
}

const USER: &str = "6f1c1f55-6f8c-4a35-9a0e-2d9d6c1b8a10";

fn request(raw: Value) -> ExportRequest {
    serde_json::from_value(raw).expect("request parses")
}

#[test]
fn unmanaged_or_malformed_policy_is_disabled_and_fails_closed() {
    assert!(!Policy::from_value(None).enabled);
    assert!(!Policy::from_value(Some(&serde_json::json!({ "enabled": true }))).enabled);
    let incoherent = serde_json::json!({
        "enabled": true, "maxBundleBytes": 1, "defaultTtlDays": 30,
        "maxTtlDays": 90, "allowedPurposes": ["colleague"],
        "audience": { "users": true, "roles": true, "departments": true, "includeSubDepartments": true },
        "supportRoleIds": [], "includeReasoning": false, "toolOutput": "truncated",
        "secretHandling": "redact", "ownerCanDelete": true, "adminContentAccess": "full"
    });
    assert!(!Policy::from_value(Some(&incoherent)).enabled);
}

#[test]
fn a_console_policy_block_parses() {
    let raw = serde_json::json!({
        "enabled": true, "maxBundleBytes": 10485760, "defaultTtlDays": 30,
        "maxTtlDays": 90, "allowedPurposes": ["colleague", "support"],
        "audience": { "users": true, "roles": false, "departments": true, "includeSubDepartments": true },
        "supportRoleIds": [], "includeReasoning": true, "toolOutput": "none",
        "secretHandling": "block", "ownerCanDelete": true, "adminContentAccess": "full"
    });
    let policy = Policy::from_value(Some(&raw));
    assert!(policy.enabled);
    assert!(policy.include_reasoning);
    assert_eq!(serde_json::to_value(&policy).expect("serialises"), raw);
}

#[test]
fn export_requests_are_checked_against_the_policy() {
    let policy = enabled_policy();
    let ok = request(serde_json::json!({
        "previewId": "a".repeat(32), "purpose": "colleague", "ttlDays": 7,
        "audience": { "users": [USER], "access": "view" }
    }));
    assert!(validate_request(&ok, &policy).is_ok());

    let archive = request(serde_json::json!({ "previewId": "x", "purpose": "archive" }));
    let refused = validate_request(&archive, &policy).expect_err("an unlisted purpose is refused");
    assert_eq!(
        refused.code(),
        crate::api_errors::ErrorCode::PurposeNotAllowed
    );
    assert_eq!(refused.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(refused.code().as_str(), "purpose_not_allowed");

    let too_long = request(serde_json::json!({ "previewId": "x", "ttlDays": 91 }));
    assert!(validate_request(&too_long, &policy).is_err());

    let subtree = request(
        serde_json::json!({ "previewId": "x", "audience": { "departments": [{ "id": USER, "includeSubDepartments": true }] } }),
    );
    assert!(validate_request(&subtree, &policy).is_ok());
    let mut exact_only = policy.clone();
    exact_only.audience.include_sub_departments = false;
    assert!(validate_request(&subtree, &exact_only).is_err());

    let bad_id =
        request(serde_json::json!({ "previewId": "x", "audience": { "users": ["not-a-uuid"] } }));
    assert!(validate_request(&bad_id, &policy).is_err());

    assert!(
        serde_json::from_value::<ExportRequest>(serde_json::json!({
            "previewId": "x", "audience": { "users": [USER], "access": "view_import" }
        }))
        .is_err()
    );

    assert!(
        serde_json::from_value::<ExportRequest>(
            serde_json::json!({ "previewId": "x", "public": true })
        )
        .is_err()
    );
}

#[test]
fn the_upload_envelope_matches_the_console_contract_and_support_drops_the_audience() {
    let parsed = bundle::parse(fixture("valid/minimal.json").as_bytes()).expect("parses");
    let audience = Audience {
        users: vec![USER.to_string()],
        access: Access::View,
        ..Audience::default()
    };
    let colleague: Value = serde_json::from_slice(
        &envelope(
            &parsed,
            super::policy::Purpose::Colleague,
            Some(7),
            &audience,
        )
        .expect("encodes"),
    )
    .expect("json");
    assert_eq!(colleague["share"]["purpose"], "colleague");
    assert_eq!(colleague["share"]["ttlDays"], 7);
    assert_eq!(colleague["share"]["audience"]["users"][0], USER);
    assert_eq!(colleague["bundle"]["format"], "ellmgate.session-export");
    assert_eq!(
        colleague.as_object().map(|map| map.len()),
        Some(2),
        "only bundle and share are sent"
    );

    let support: Value = serde_json::from_slice(
        &envelope(&parsed, super::policy::Purpose::Support, None, &audience).expect("encodes"),
    )
    .expect("json");
    assert_eq!(support["share"]["audience"]["users"], serde_json::json!([]));
    assert!(support["share"].get("ttlDays").is_none());
}

#[test]
fn uuid_check_is_strict() {
    assert!(is_uuid(USER));
    assert!(!is_uuid("../../etc/passwd"));
    assert!(!is_uuid("6f1c1f55-6f8c-4a35-9a0e-2d9d6c1b8a1"));
    assert!(!is_uuid("6f1c1f55x6f8c-4a35-9a0e-2d9d6c1b8a10"));
}

#[test]
fn query_encoding_escapes_everything_but_unreserved() {
    assert_eq!(
        super::routes::encode_query("a b&c=d/é"),
        "a%20b%26c%3Dd%2F%C3%A9"
    );
}

#[test]
fn a_disabled_policy_blocks_every_export_action_with_a_clear_code() {
    use axum::response::IntoResponse;
    let disabled = super::routes::require_enabled(Policy::disabled()).expect_err("disabled");
    assert_eq!(disabled.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(
        disabled.code(),
        crate::api_errors::ErrorCode::SessionExportsDisabled
    );
    let response = super::error::no_store(disabled.into_response());
    assert_eq!(
        response
            .headers()
            .get("cache-control")
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    assert!(super::routes::require_enabled(enabled_policy()).is_ok());
}

fn refusal(status: u16, code: &str, message: &str) -> Vec<u8> {
    serde_json::json!({ "error": { "code": code, "message": message, "status": status } })
        .to_string()
        .into_bytes()
}

#[test]
fn console_errors_pass_through_without_leaking_server_details() {
    use crate::api_errors::ErrorCode;
    use axum::http::StatusCode;
    let conflict = super::console::error_from_console(
        StatusCode::CONFLICT,
        &refusal(
            409,
            "idempotency_key_reused",
            "This Idempotency-Key was already used",
        ),
    );
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    assert_eq!(conflict.code(), ErrorCode::IdempotencyKeyReused);
    assert_eq!(
        conflict.body()["error"]["message"],
        ErrorCode::IdempotencyKeyReused.message()
    );

    let server = super::console::error_from_console(
        StatusCode::INTERNAL_SERVER_ERROR,
        serde_json::json!({ "error": "relation session_export does not exist", "code": "X;DROP" })
            .to_string()
            .as_bytes(),
    );
    assert_eq!(server.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(server.code(), ErrorCode::UpstreamFailed);
    assert!(!server.body().to_string().contains("relation"));

    let refused = super::console::error_from_console(
        StatusCode::UNAUTHORIZED,
        &refusal(401, "unauthorized", "Authentication is required"),
    );
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(refused.code(), ErrorCode::SessionExpired);
}

#[test]
fn a_console_refusal_never_relays_the_console_message() {
    use crate::api_errors::ErrorCode;
    use axum::http::StatusCode;
    let held = super::console::error_from_console(
        StatusCode::CONFLICT,
        &refusal(
            409,
            "legal_hold",
            "This export of jane@example.com is on legal hold",
        ),
    );
    assert_eq!(held.status(), StatusCode::CONFLICT);
    assert_eq!(held.code(), ErrorCode::Conflict);
    assert!(!held.body().to_string().contains("jane"));

    let forbidden = super::console::error_from_console(
        StatusCode::FORBIDDEN,
        &refusal(
            403,
            "license_required",
            "Legal hold requires the Enterprise edition",
        ),
    );
    assert_eq!(forbidden.code(), ErrorCode::Forbidden);
}

#[test]
fn console_validation_issues_are_relayed_as_typed_details() {
    use crate::api_errors::ErrorCode;
    use axum::http::StatusCode;
    let raw = serde_json::json!({
        "error": {
            "code": "invalid_request",
            "message": "The request is not valid",
            "status": 400,
            "details": {
                "issues": [{ "path": "audience.users", "message": "Sharing with users is disabled" }],
                "internal": "dropped"
            }
        }
    })
    .to_string();
    let error = super::console::error_from_console(StatusCode::BAD_REQUEST, raw.as_bytes());
    assert_eq!(error.code(), ErrorCode::InvalidRequest);
    assert_eq!(
        error.body()["error"]["details"],
        serde_json::json!({
            "issues": [{ "path": "audience.users", "message": "Sharing with users is disabled" }]
        })
    );
}

#[test]
fn an_invalid_console_configuration_is_reported_apart_from_a_missing_console() {
    use crate::api_errors::ErrorCode;
    use crate::enrollment::console::InvalidAdminConsole;
    use crate::enrollment::console_url::ConsoleUrlError;
    let missing = super::console::console_error(Ok(None)).expect("missing console");
    assert_eq!(missing.code(), ErrorCode::ConsoleNotConfigured);
    let invalid =
        super::console::console_error(Err(InvalidAdminConsole::Url(ConsoleUrlError::Userinfo)))
            .expect("invalid console");
    assert_eq!(invalid.code(), ErrorCode::ConsoleMisconfigured);
    assert_eq!(
        invalid.body()["error"]["message"],
        ErrorCode::ConsoleMisconfigured.message()
    );
    let unreadable =
        super::console::console_error(Err(InvalidAdminConsole::EnrollmentConfig)).expect("bad");
    assert_eq!(unreadable.code(), ErrorCode::ConsoleMisconfigured);
    let usable = crate::enrollment::console::AdminConsole::parse("https://console.example")
        .expect("console");
    assert_eq!(super::console::console_error(Ok(Some(usable))), None);
}

#[test]
fn the_export_list_forwards_a_valid_page_request_and_refuses_anything_else() {
    use super::routes::{ListQuery, list_path};
    let query = |scope: Option<&str>, cursor: Option<&str>, limit: Option<u16>| ListQuery {
        scope: scope.map(str::to_string),
        cursor: cursor.map(str::to_string),
        limit,
    };
    assert_eq!(
        list_path(query(None, None, None)).ok().as_deref(),
        Some("/api/v1/session-exports?scope=mine")
    );
    assert_eq!(
        list_path(query(Some("all"), Some("b2Zmc2V0Ojk"), Some(20)))
            .ok()
            .as_deref(),
        Some("/api/v1/session-exports?scope=all&cursor=b2Zmc2V0Ojk&limit=20")
    );
    for refused in [
        query(Some("everyone"), None, None),
        query(None, Some("a&scope=all"), None),
        query(None, Some(""), None),
        query(None, None, Some(0)),
        query(None, None, Some(201)),
    ] {
        assert!(list_path(refused).is_err());
    }
}
