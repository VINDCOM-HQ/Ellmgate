use serde_json::json;

use super::*;

fn details(value: Value) -> JsonObject {
    match value {
        Value::Object(map) => map,
        other => panic!("expected an object, got {other}"),
    }
}

fn team_cap() -> JsonObject {
    details(json!({
        "limit": { "name": "Team cap", "kind": "tokens", "blockedUntil": "2026-08-30T00:00:00Z" }
    }))
}

#[test]
fn a_quota_code_reads_the_typed_limit_from_the_details() {
    let denial = UsageDenial::from_code(Some(QUOTA_EXCEEDED), Some(&team_cap()), None)
        .expect("quota denial");
    let error = denial.session_error();
    assert_eq!(error["name"], ERROR_NAME);
    assert_eq!(message_of(&error), QUOTA_EXCEEDED_MESSAGE);
    assert_eq!(
        error["data"]["limit"],
        json!({ "name": "Team cap", "kind": "tokens", "blockedUntil": "2026-08-30T00:00:00Z" })
    );
    assert!(error["data"].get("retryAfterSeconds").is_none());
}

#[test]
fn a_cost_limit_without_name_or_reset_keeps_the_fixed_text_and_the_typed_kind() {
    let unnamed =
        details(json!({ "limit": { "name": null, "kind": "cost", "blockedUntil": null } }));
    let error = UsageDenial::from_code(Some(QUOTA_EXCEEDED), Some(&unnamed), None)
        .expect("quota denial")
        .session_error();
    assert_eq!(message_of(&error), QUOTA_EXCEEDED_MESSAGE);
    assert_eq!(error["data"]["limit"]["kind"], json!("cost"));
}

#[test]
fn the_quota_details_are_closed() {
    for open in [
        json!({ "limit": { "name": "x", "kind": "tokens", "blockedUntil": null }, "extra": 1 }),
        json!({ "limit": { "name": "x", "kind": "tokens", "blockedUntil": null, "extra": 1 } }),
        json!({ "limit": { "name": "x", "kind": "spend", "blockedUntil": null } }),
    ] {
        assert_eq!(
            QuotaLimitDetails::from_details(Some(&details(open.clone()))),
            None,
            "{open}"
        );
    }
}

#[test]
fn a_quota_code_without_readable_details_keeps_the_generic_token_wording() {
    let error = UsageDenial::from_code(Some(QUOTA_EXCEEDED), None, Some(120))
        .expect("quota denial")
        .session_error();
    assert_eq!(
        error["data"]["limit"],
        json!({ "name": null, "kind": "tokens", "blockedUntil": null })
    );
    assert_eq!(error["data"]["retryAfterSeconds"], json!(120));
}

#[test]
fn only_the_two_denial_codes_are_usage_denials() {
    assert_eq!(
        UsageDenial::from_code(Some(ACCOUNT_SUSPENDED), None, None),
        Some(UsageDenial::Suspended)
    );
    assert_eq!(
        UsageDenial::from_code(Some("policy_denied"), None, None),
        None
    );
    assert_eq!(UsageDenial::from_code(None, Some(&team_cap()), None), None);
}

#[test]
fn a_suspension_always_shows_the_fixed_message() {
    let error = UsageDenial::Suspended.session_error();
    assert_eq!(error["name"], SUSPENDED_ERROR_NAME);
    assert_eq!(error["data"]["code"], ACCOUNT_SUSPENDED);
    assert_eq!(message_of(&error), SUSPENDED_MESSAGE);
    assert!(is_denial_error(&error));
}

#[test]
fn a_long_limit_name_is_capped() {
    let long = details(json!({
        "limit": { "name": "n".repeat(500), "kind": "tokens", "blockedUntil": null }
    }));
    let error = UsageDenial::from_code(Some(QUOTA_EXCEEDED), Some(&long), None)
        .expect("quota denial")
        .session_error();
    assert_eq!(
        error["data"]["limit"]["name"]
            .as_str()
            .map(|name| name.chars().count()),
        Some(120)
    );
}

#[test]
fn the_retry_after_header_is_read_and_capped_at_one_hour() {
    let mut headers = reqwest::header::HeaderMap::new();
    assert_eq!(retry_after_seconds(&headers), None);
    headers.insert(reqwest::header::RETRY_AFTER, "90".parse().expect("header"));
    assert_eq!(retry_after_seconds(&headers), Some(90));
    headers.insert(
        reqwest::header::RETRY_AFTER,
        "86400".parse().expect("header"),
    );
    assert_eq!(retry_after_seconds(&headers), Some(3600));
    headers.insert(
        reqwest::header::RETRY_AFTER,
        "soon".parse().expect("header"),
    );
    assert_eq!(retry_after_seconds(&headers), None);
}
