use serde_json::{Value, json};

use super::*;

const RETIRED_SETTING: &str = concat!("autoApprove", "Permissions");

fn rule(permission: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": pattern, "action": action })
}

async fn pending_request(session_id: &str) -> String {
    for _ in 0..2000 {
        if let Some(id) = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
            .and_then(|item| item.get("id").and_then(Value::as_str).map(String::from))
        {
            return id;
        }
        tokio::task::yield_now().await;
    }
    panic!("no permission request was asked for {session_id}");
}

fn still_pending(request_id: &str) -> bool {
    list()
        .iter()
        .any(|item| item.get("id").and_then(Value::as_str) == Some(request_id))
}

fn offered_always(request_id: &str) -> Option<Value> {
    list()
        .into_iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(request_id))
        .map(|item| item["always"].clone())
}

fn session_of(test_id: &str) -> String {
    format!("session-policy-{test_id}")
}

struct Asked {
    directory: String,
    request_id: String,
    handle: tokio::task::JoinHandle<Decision>,
}

async fn start_ask(
    test_id: &str,
    permission: &str,
    ruleset: Vec<Value>,
    severity: AskSeverity,
) -> Asked {
    let directory = format!("/tmp/permission-policy-{test_id}");
    let session_id = format!("session-policy-{test_id}");
    let task_directory = directory.clone();
    let task_session = session_id.clone();
    let task_permission = permission.to_string();
    let handle = tokio::spawn(async move {
        ask_with_agent_ruleset(AskRequest {
            directory: &task_directory,
            session_id: &task_session,
            permission: &task_permission,
            patterns: &[String::from("target/file.txt")],
            always: &[String::from("*")],
            ruleset: &ruleset,
            is_mcp: false,
            agent_ruleset: None,
            normalised: None,
            severity,
        })
        .await
    });
    let request_id = pending_request(&session_id).await;
    Asked {
        directory,
        request_id,
        handle,
    }
}

async fn blocked_event_for(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    tool: &str,
) -> bool {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        let Ok(Ok(event)) = tokio::time::timeout(remaining, events.recv()).await else {
            return false;
        };
        if event.payload.get("type").and_then(Value::as_str)
            == Some("enterprise.permission.auto_approve_blocked")
            && event.payload["properties"]["toolName"] == json!(tool)
        {
            return true;
        }
    }
}

#[tokio::test]
async fn every_permission_a_policy_marks_ask_is_asked_every_time_it_is_used() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    for permission in [
        "edit",
        "write",
        "bash",
        "read",
        "webfetch",
        "external_directory",
    ] {
        for round in 0..2 {
            let asked = start_ask(
                &format!("ask-{permission}-{round}"),
                permission,
                vec![rule(permission, "*", "ask_every_time")],
                AskSeverity::default(),
            )
            .await;
            assert!(still_pending(&asked.request_id), "{permission}");
            assert_eq!(offered_always(&asked.request_id), Some(json!([])));
            assert_eq!(
                respond(&asked.directory, &asked.request_id, Reply::Always),
                Err(ReplyRefusal::AlwaysNotPermitted),
                "{permission}"
            );
            assert!(still_pending(&asked.request_id), "{permission}");
            respond(&asked.directory, &asked.request_id, Reply::Once).expect("once is accepted");
            let decision = asked.handle.await.unwrap_or(Decision::Rejected(None));
            assert!(matches!(decision, Decision::Allowed), "{permission}");
            assert!(
                approved_snapshot(&session_of(&format!("ask-{permission}-{round}"))).is_empty()
            );
        }
    }
}

#[tokio::test]
async fn the_built_in_fallback_asks_for_edit_and_never_approves_it_automatically() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let mut events = crate::event_hub::subscribe();
    let asked = start_ask("fallback-edit", "edit", Vec::new(), AskSeverity::default()).await;
    reply(&asked.request_id, Reply::Once, true).expect("the automated reply is absorbed");
    assert!(blocked_event_for(&mut events, "edit").await);
    assert!(
        still_pending(&asked.request_id),
        "an automated approval must leave the request waiting for a person"
    );
    assert_eq!(
        offered_always(&asked.request_id),
        Some(json!(["target/file.txt"]))
    );
    reply(&asked.request_id, Reply::Once, false).expect("once is accepted");
    let decision = asked.handle.await.unwrap_or(Decision::Rejected(None));
    assert!(matches!(decision, Decision::Allowed));
    revoke_standing_approvals();
}

#[tokio::test]
async fn an_automated_approval_is_refused_for_every_permission_and_reply() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    for permission in ["edit", "write", "bash", "read", "webfetch"] {
        for answer in [Reply::Once, Reply::Always] {
            let mut events = crate::event_hub::subscribe();
            let asked = start_ask(
                &format!("automated-{permission}"),
                permission,
                vec![rule(permission, "*", "ask")],
                AskSeverity::default(),
            )
            .await;
            reply(&asked.request_id, answer, true).expect("the automated reply is absorbed");
            assert!(
                blocked_event_for(&mut events, permission).await,
                "{permission}"
            );
            assert!(still_pending(&asked.request_id), "{permission}");
            reply(&asked.request_id, Reply::Reject(None), true).expect("a rejection is accepted");
            let decision = asked.handle.await.unwrap_or(Decision::Allowed);
            assert!(matches!(decision, Decision::Rejected(None)), "{permission}");
            assert!(approved_snapshot(&session_of(&format!("automated-{permission}"))).is_empty());
        }
    }
}

#[test]
fn the_managed_auto_approve_list_no_longer_exists() {
    assert!(!include_str!("permission.rs").contains(RETIRED_SETTING));
    assert!(!crate::config_keys::MANAGED_ONLY_CONFIG_KEYS.contains(&RETIRED_SETTING));
    assert!(!crate::config_keys::USER_CONFIG_KEYS.contains(&RETIRED_SETTING));
}

#[tokio::test]
async fn a_destructive_ask_offers_no_always_and_refuses_an_always_reply() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let asked = start_ask(
        "destructive",
        "bash",
        vec![rule("bash", "*", "ask_allow_session")],
        AskSeverity {
            forced: false,
            destructive: true,
        },
    )
    .await;
    assert_eq!(offered_always(&asked.request_id), Some(json!([])));
    assert_eq!(
        respond(&asked.directory, &asked.request_id, Reply::Always),
        Err(ReplyRefusal::AlwaysNotPermitted)
    );
    respond(&asked.directory, &asked.request_id, Reply::Once).expect("once is accepted");
    let decision = asked.handle.await.unwrap_or(Decision::Rejected(None));
    assert!(matches!(decision, Decision::Allowed));
    assert!(approved_snapshot(&session_of("destructive")).is_empty());
}

#[tokio::test]
async fn a_forced_prompt_never_offers_a_session_approval() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let asked = start_ask(
        "forced",
        "edit",
        vec![rule("edit", "*", "allow")],
        AskSeverity {
            forced: true,
            destructive: false,
        },
    )
    .await;
    assert_eq!(offered_always(&asked.request_id), Some(json!([])));
    assert_eq!(
        respond(&asked.directory, &asked.request_id, Reply::Always),
        Err(ReplyRefusal::AlwaysNotPermitted)
    );
    respond(&asked.directory, &asked.request_id, Reply::Once).expect("once is accepted");
    assert!(matches!(
        asked.handle.await.unwrap_or(Decision::Rejected(None)),
        Decision::Allowed
    ));
}

#[tokio::test]
async fn an_ask_every_time_rule_refuses_an_always_reply_and_keeps_the_request_waiting() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let asked = start_ask(
        "policy-always",
        "policy_probe",
        vec![rule("policy_probe", "*", "ask_every_time")],
        AskSeverity::default(),
    )
    .await;
    assert_eq!(offered_always(&asked.request_id), Some(json!([])));
    assert_eq!(
        reply(&asked.request_id, Reply::Always, false),
        Err(ReplyRefusal::AlwaysNotPermitted)
    );
    assert!(still_pending(&asked.request_id));
    respond(&asked.directory, &asked.request_id, Reply::Once).expect("once is accepted");
    assert!(matches!(
        asked.handle.await.unwrap_or(Decision::Rejected(None)),
        Decision::Allowed
    ));
    assert!(approved_snapshot(&session_of("policy-always")).is_empty());
}

#[tokio::test]
async fn a_session_approval_is_remembered_for_that_session_only() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let ruleset = vec![rule("policy_probe", "*", "ask_allow_session")];
    let asked = start_ask(
        "session-a",
        "policy_probe",
        ruleset.clone(),
        AskSeverity::default(),
    )
    .await;
    assert_eq!(
        offered_always(&asked.request_id),
        Some(json!(["target/file.txt"]))
    );
    respond(&asked.directory, &asked.request_id, Reply::Always).expect("always is accepted");
    assert!(matches!(
        asked.handle.await.unwrap_or(Decision::Rejected(None)),
        Decision::Allowed
    ));
    assert_eq!(
        evaluate(
            "policy_probe",
            "target/file.txt",
            &[&approved_snapshot(&session_of("session-a"))]
        ),
        "allow"
    );

    let repeated = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/permission-policy-session-a",
        session_id: &session_of("session-a"),
        permission: "policy_probe",
        patterns: &[String::from("target/file.txt")],
        always: &[String::from("*")],
        ruleset: &ruleset,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await;
    assert!(matches!(repeated, Decision::Allowed));

    let other = start_ask("session-b", "policy_probe", ruleset, AskSeverity::default()).await;
    assert!(
        still_pending(&other.request_id),
        "another session must be asked again"
    );
    assert!(approved_snapshot(&session_of("session-b")).is_empty());
    respond(&other.directory, &other.request_id, Reply::Reject(None)).expect("reject is accepted");
    let _ = other.handle.await;
    revoke_standing_approvals();
}

#[tokio::test]
async fn deleting_a_session_drops_its_session_approvals() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    revoke_standing_approvals();
    let marker = rule("policy_probe", "*", "allow");
    approvals::remember(&session_of("deleted"), vec![marker.clone()]);
    approvals::remember(&session_of("kept"), vec![marker.clone()]);
    assert_eq!(approvals::session_count(), 2);
    revoke_session_approvals(&session_of("deleted"));
    assert!(approved_snapshot(&session_of("deleted")).is_empty());
    assert_eq!(approved_snapshot(&session_of("kept")), vec![marker]);
    revoke_standing_approvals();
    assert_eq!(approvals::session_count(), 0);
}

#[test]
fn ask_every_time_beats_ask_for_the_session_when_rules_combine() {
    let combined = combine_decisions(&[
        rule("bash", "*", "ask_allow_session"),
        rule("bash", "*", "ask"),
    ]);
    assert_eq!(combined["action"], json!("ask"));
    let combined = combine_decisions(&[
        rule("bash", "*", "allow"),
        rule("bash", "*", "ask_allow_session"),
    ]);
    assert_eq!(combined["action"], json!("ask_allow_session"));
    let combined = combine_decisions(&[
        rule("bash", "*", "ask_allow_session"),
        rule("bash", "*", "deny"),
    ]);
    assert_eq!(combined["action"], json!("deny"));
}

#[test]
fn a_refusal_carries_the_contract_codes() {
    assert_eq!(
        ReplyRefusal::AlwaysNotPermitted.code(),
        "allow_always_not_permitted"
    );
    assert_eq!(ReplyRefusal::AlwaysNotPermitted.status().as_u16(), 409);
    assert_eq!(ReplyRefusal::NotPending.code(), "approval_not_pending");
    assert_eq!(ReplyRefusal::NotPending.status().as_u16(), 404);
    assert_eq!(
        reply("ap_never_asked", Reply::Once, false),
        Err(ReplyRefusal::NotPending)
    );
}

fn layered(rule: Value, layer: &str, authority_only: bool) -> Value {
    let mut fields = rule.as_object().cloned().unwrap_or_default();
    fields.insert(String::from("managed"), Value::Bool(true));
    fields.insert(String::from("managedLayer"), Value::from(layer));
    if authority_only {
        fields.insert(String::from(AUTHORITY_ONLY), Value::Bool(true));
    }
    Value::Object(fields)
}

fn persona(rule: Value) -> Value {
    layered(rule, crate::agent::PERSONA_LAYER, false)
}

fn policy(rule: Value) -> Value {
    layered(rule, "policy", true)
}

fn shell_action(command: &str, ruleset: &[Value]) -> String {
    let normalised =
        crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
    let decisions: Vec<Value> = build_contexts_with(
        TargetKind::Text,
        "bash",
        &[command.to_string()],
        ruleset,
        &[],
        Some(&normalised),
    )
    .into_iter()
    .map(|(_, rule)| rule)
    .collect();
    combine_decisions(&decisions)
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("ask")
        .to_string()
}

const SIDE_EFFECTS: [&str; 3] = ["mkdir x", "cat README.md", "curl https://example.com"];

#[test]
fn a_persona_catch_all_allow_under_a_policy_bash_ask_still_asks_for_side_effects() {
    let ruleset = [
        rule("bash", "*", "ask"),
        persona(rule("*", "*", "allow")),
        policy(rule("bash", "*", "ask")),
    ];
    for command in SIDE_EFFECTS {
        assert_eq!(shell_action(command, &ruleset), "ask", "{command}");
    }
}

#[test]
fn a_persona_catch_all_allow_under_a_policy_catch_all_allow_runs_side_effects() {
    let ruleset = [
        rule("bash", "*", "ask"),
        persona(rule("*", "*", "allow")),
        policy(rule("*", "*", "allow")),
    ];
    for command in SIDE_EFFECTS {
        assert_eq!(shell_action(command, &ruleset), "allow", "{command}");
    }
}

#[test]
fn a_policy_network_intent_deny_beats_a_persona_catch_all_allow() {
    let ruleset = [
        persona(rule("*", "*", "allow")),
        policy(rule("*", "*", "allow")),
        json!({ "permission": "*", "intent": "network", "pattern": "*", "action": "deny", "managed": true }),
    ];
    assert_eq!(shell_action("curl https://example.com", &ruleset), "deny");
    assert_eq!(shell_action("mkdir x", &ruleset), "allow");
}

#[test]
fn a_persona_bash_allow_without_a_catch_all_keeps_asking_for_side_effects() {
    let ruleset = [
        rule("bash", "*", "ask"),
        persona(rule("bash", "*", "allow")),
        policy(rule("*", "*", "allow")),
    ];
    for command in SIDE_EFFECTS {
        assert_eq!(shell_action(command, &ruleset), "ask", "{command}");
    }
}
