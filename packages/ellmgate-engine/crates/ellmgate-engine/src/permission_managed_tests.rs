use serde_json::{Value, json};

use super::*;

fn rule(permission: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": pattern, "action": action })
}

fn managed(permission: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": pattern, "action": action, "managed": true })
}

fn decide(permission: &str, pattern: &str, ruleset: &[Value], approved: &[Value]) -> String {
    let contexts = build_contexts_with(
        TargetKind::Text,
        permission,
        &[pattern.to_string()],
        ruleset,
        approved,
        None,
    );
    contexts
        .first()
        .and_then(|(_, decision)| decision.get("action").and_then(Value::as_str))
        .unwrap_or("ask")
        .to_string()
}

#[test]
fn a_standing_always_on_read_never_overrides_a_managed_read_deny() {
    let ruleset = vec![
        rule("read", "*", "ask"),
        managed("read", "secrets/*", "deny"),
    ];
    let approved = vec![rule("read", "*", "allow")];
    assert_eq!(
        decide("read", "secrets/key.pem", &ruleset, &approved),
        "deny"
    );
    assert_eq!(decide("read", ".env", &ruleset, &approved), "allow");
}

#[test]
fn a_standing_webfetch_origin_approval_never_overrides_a_managed_path_deny() {
    let ruleset = vec![managed(
        "webfetch",
        "https://intranet.example/secret/*",
        "deny",
    )];
    let approved = vec![rule("webfetch", "https://intranet.example/*", "allow")];
    assert_eq!(
        decide(
            "webfetch",
            "https://intranet.example/secret/payroll",
            &ruleset,
            &approved
        ),
        "deny"
    );
    assert_eq!(
        decide(
            "webfetch",
            "https://intranet.example/wiki",
            &ruleset,
            &approved
        ),
        "allow"
    );
}

#[test]
fn non_managed_denies_keep_last_match_semantics() {
    let ruleset = vec![
        rule("edit", "*", "deny"),
        rule("edit", ".ellmgate/plans/*.md", "allow"),
    ];
    assert_eq!(
        decide("edit", ".ellmgate/plans/a.md", &ruleset, &[]),
        "allow"
    );
    assert_eq!(decide("edit", "src/main.rs", &ruleset, &[]), "deny");
}

#[test]
fn a_blanket_always_is_not_offered_when_a_managed_deny_covers_the_permission() {
    let ruleset = vec![managed("read", "secrets/*", "deny")];
    let offered = offered_always(
        "read",
        &[String::from("*")],
        &[String::from("/repo/.env")],
        &ruleset,
    );
    assert_eq!(offered, vec![String::from("/repo/.env")]);
}

#[test]
fn a_blanket_always_is_still_offered_without_a_managed_deny() {
    let ruleset = vec![rule("read", "secrets/*", "deny")];
    let offered = offered_always(
        "read",
        &[String::from("*")],
        &[String::from("/repo/.env")],
        &ruleset,
    );
    assert_eq!(offered, vec![String::from("*")]);
}

#[tokio::test]
async fn standing_approvals_are_revoked_when_policy_is_refreshed() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let marker = rule("revocation-test-permission", "*", "allow");
    approvals::remember("revocation-refresh-session", vec![marker.clone()]);
    assert!(approved_snapshot("revocation-refresh-session").contains(&marker));

    let task = tokio::spawn(revoke_on_policy_refresh());
    tokio::task::yield_now().await;
    crate::event_hub::publish(
        "global",
        crate::event_kind::EventKind::SettingsChanged,
        json!({}),
    );
    for _ in 0..200 {
        if !approved_snapshot("revocation-refresh-session").contains(&marker) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    task.abort();
    assert!(!approved_snapshot("revocation-refresh-session").contains(&marker));
}

#[tokio::test]
async fn revoking_standing_approvals_clears_them() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let marker = rule("revocation-direct-permission", "*", "allow");
    approvals::remember("revocation-direct-session", vec![marker.clone()]);
    revoke_standing_approvals();
    assert!(!approved_snapshot("revocation-direct-session").contains(&marker));
}

#[test]
fn a_managed_persona_allow_after_its_own_blanket_deny_decides_after_approvals() {
    let ruleset = vec![
        rule("glob", "*", "ask"),
        managed("*", "*", "deny"),
        managed("glob", "*", "allow"),
    ];
    assert_eq!(decide("glob", "**/*.txt", &ruleset, &[]), "allow");
    assert_eq!(decide("edit", "src/main.rs", &ruleset, &[]), "deny");
    let approved = vec![rule("edit", "*", "allow")];
    assert_eq!(decide("edit", "src/main.rs", &ruleset, &approved), "deny");
}

#[test]
fn a_standing_approval_still_answers_a_managed_persona_ask() {
    let ruleset = vec![managed("lookup_find", "*", "ask")];
    let approved = vec![rule("lookup_find", "*", "allow")];
    assert_eq!(decide("lookup_find", "x", &ruleset, &approved), "allow");
    assert_eq!(decide("lookup_find", "x", &ruleset, &[]), "ask");
}

#[test]
fn an_organisation_deny_after_the_persona_block_still_wins() {
    let ruleset = vec![
        managed("*", "*", "deny"),
        managed("webfetch", "*", "allow"),
        managed("webfetch", "*", "deny"),
    ];
    let approved = vec![rule("webfetch", "*", "allow")];
    assert_eq!(
        decide("webfetch", "https://example.com", &ruleset, &approved),
        "deny"
    );
}
