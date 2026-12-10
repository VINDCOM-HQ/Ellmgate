use serde_json::{Value, json};

use super::*;

fn rule(permission: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": pattern, "action": action })
}

fn managed(permission: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": pattern, "action": action, "managed": true })
}

fn approval(permission: &str, pattern: &str, deciding: &Value) -> Value {
    json!({
        "permission": permission,
        "pattern": pattern,
        "action": "allow",
        "exact": true,
        "rule": rule_identity(deciding),
    })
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
        rule("read", "*", "ask_allow_session"),
        managed("read", "secrets/*", "deny"),
    ];
    let approved = vec![
        approval("read", ".env", &ruleset[0]),
        approval("read", "secrets/key.pem", &ruleset[0]),
    ];
    assert_eq!(
        decide("read", "secrets/key.pem", &ruleset, &approved),
        "deny"
    );
    assert_eq!(decide("read", ".env", &ruleset, &approved), "allow");
}

#[test]
fn a_standing_webfetch_origin_approval_never_overrides_a_managed_path_deny() {
    let ruleset = vec![
        rule("webfetch", "*", "ask_allow_session"),
        managed("webfetch", "https://intranet.example/secret/*", "deny"),
    ];
    let approved = vec![
        approval("webfetch", "https://intranet.example/wiki", &ruleset[0]),
        approval(
            "webfetch",
            "https://intranet.example/secret/payroll",
            &ruleset[0],
        ),
    ];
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
fn a_standing_approval_answers_a_managed_ask_that_allows_session_approval() {
    let ruleset = vec![managed("lookup_find", "*", "ask_allow_session")];
    let approved = vec![approval("lookup_find", "x", &ruleset[0])];
    assert_eq!(decide("lookup_find", "x", &ruleset, &approved), "allow");
    assert_eq!(
        decide("lookup_find", "y", &ruleset, &approved),
        "ask_allow_session"
    );
    assert_eq!(
        decide("lookup_find", "x", &ruleset, &[]),
        "ask_allow_session"
    );
}

#[test]
fn a_standing_approval_never_answers_a_managed_ask_every_time() {
    let ruleset = vec![managed("lookup_find", "*", "ask_every_time")];
    let approved = vec![approval("lookup_find", "x", &ruleset[0])];
    assert_eq!(
        decide("lookup_find", "x", &ruleset, &approved),
        "ask_every_time"
    );
}

#[test]
fn a_blanket_session_approval_never_skips_a_narrower_organisation_ask() {
    let ruleset = vec![
        managed("read", "*", "ask_allow_session"),
        managed("read", "/repo/secrets/*", "ask"),
    ];
    let approved = vec![
        approval("read", "/repo/README.md", &ruleset[0]),
        approval("read", "/repo/secrets/key", &ruleset[0]),
    ];
    assert_eq!(
        decide("read", "/repo/README.md", &ruleset, &approved),
        "allow"
    );
    assert_eq!(
        decide("read", "/repo/secrets/key", &ruleset, &approved),
        "ask"
    );
}

#[test]
fn a_session_approval_never_overrides_an_agent_deny() {
    let ruleset = vec![
        rule("read", "*", "ask_allow_session"),
        rule("edit", "*", "deny"),
    ];
    let approved = vec![rule("edit", "*", "allow")];
    assert_eq!(decide("edit", "src/main.rs", &ruleset, &approved), "deny");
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

fn delete_intent(action: &str) -> Value {
    json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": action })
}

fn managed_delete_intent(action: &str) -> Value {
    json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": action, "managed": true })
}

fn opaque_decision(ruleset: &[Value], approved: &[Value], opaque: bool) -> Value {
    let command = crate::shell_parser::NormalisedCommand {
        raw: String::from("eval \"$cleanup\""),
        opaque,
        ..Default::default()
    };
    build_contexts_with(
        TargetKind::Text,
        "bash",
        &[String::from("eval \"$cleanup\"")],
        ruleset,
        approved,
        Some(&command),
    )
    .into_iter()
    .next()
    .map(|(_, decision)| decision)
    .unwrap_or(Value::Null)
}

fn action(decision: &Value) -> &str {
    decision
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("none")
}

#[test]
fn an_opaque_command_is_denied_under_an_organisation_delete_deny() {
    let ruleset = vec![
        rule("*", "*", "allow"),
        delete_intent("deny"),
        managed_delete_intent("deny"),
    ];
    let decision = opaque_decision(&ruleset, &[], true);
    assert_eq!(action(&decision), "deny");
    let denial = Denial::from_rule(&decision, "bash", false);
    assert_eq!(denial.source, DenialSource::Organisation);
}

#[test]
fn a_session_approval_never_turns_an_opaque_organisation_deny_into_an_allow() {
    let ruleset = vec![
        rule("*", "*", "ask_allow_session"),
        delete_intent("deny"),
        managed_delete_intent("deny"),
    ];
    let approved = vec![rule("bash", "*", "allow")];
    assert_eq!(action(&opaque_decision(&ruleset, &approved, true)), "deny");
}

#[test]
fn an_opaque_command_asks_under_an_organisation_delete_ask() {
    for ask in ["ask", "ask_allow_session"] {
        let ruleset = vec![rule("*", "*", "allow"), managed_delete_intent(ask)];
        assert_eq!(
            action(&opaque_decision(&ruleset, &[], true)),
            "ask_every_time",
            "{ask}"
        );
        let ruleset = vec![rule("*", "*", "allow"), delete_intent(ask)];
        assert_eq!(
            action(&opaque_decision(&ruleset, &[], true)),
            "ask_every_time",
            "{ask}"
        );
    }
}

#[test]
fn a_command_the_engine_understood_is_not_caught_by_an_unscoped_delete_deny() {
    let ruleset = vec![
        rule("*", "*", "allow"),
        delete_intent("deny"),
        managed_delete_intent("deny"),
    ];
    assert_eq!(action(&opaque_decision(&ruleset, &[], false)), "allow");
}
