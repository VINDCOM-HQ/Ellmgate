use serde_json::{Value, json};

use super::*;

struct Asked {
    item: Value,
    mapped: ellmgate_engine_api::approval::ApprovalRequest,
    decision: Decision,
}

async fn ask_once(
    session_id: &str,
    command: &str,
    ruleset: &[Value],
    severity: AskSeverity,
    reply: Reply,
) -> Option<Asked> {
    let waiting = session_id.to_string();
    let rules = ruleset.to_vec();
    let command = command.to_string();
    let handle = tokio::spawn(async move {
        let patterns = vec![command.clone()];
        let always = vec![String::from("*")];
        ask_with_agent_ruleset(AskRequest {
            directory: "/tmp",
            session_id: &waiting,
            permission: "bash",
            patterns: &patterns,
            always: &always,
            ruleset: &rules,
            is_mcp: false,
            agent_ruleset: None,
            normalised: None,
            severity,
        })
        .await
    });
    loop {
        if handle.is_finished() {
            let _ = handle.await;
            return None;
        }
        let pending = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id));
        if let Some(item) = pending {
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let mapped = crate::api_v1::map::resources::approval(&item);
            let _ = respond("/tmp", &id, reply);
            let decision = handle.await.unwrap_or(Decision::Rejected(None));
            return Some(Asked {
                item,
                mapped,
                decision,
            });
        }
        tokio::task::yield_now().await;
    }
}

async fn settled(session_id: &str, command: &str, ruleset: &[Value]) -> Option<Decision> {
    let waiting = session_id.to_string();
    let rules = ruleset.to_vec();
    let command = command.to_string();
    let handle = tokio::spawn(async move {
        let patterns = vec![command];
        ask_with_agent_ruleset(AskRequest {
            directory: "/tmp",
            session_id: &waiting,
            permission: "bash",
            patterns: &patterns,
            always: &patterns,
            ruleset: &rules,
            is_mcp: false,
            agent_ruleset: None,
            normalised: None,
            severity: AskSeverity::default(),
        })
        .await
    });
    loop {
        if handle.is_finished() {
            return handle.await.ok();
        }
        if let Some(item) = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
        {
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let _ = respond("/tmp", &id, Reply::Reject(None));
            let _ = handle.await;
            return None;
        }
        tokio::task::yield_now().await;
    }
}

fn organisation(pattern: &str, action: &str) -> Value {
    json!({ "permission": "bash", "pattern": pattern, "action": action, "managed": true, "position": 1 })
}

#[tokio::test]
async fn an_organisation_ask_offers_the_session_for_the_exact_command_only() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let session = "session-offer-ask";
    revoke_session_approvals(session);
    let rules = vec![organisation("*", "ask")];
    let asked = ask_once(
        session,
        "rm -rf build",
        &rules,
        AskSeverity::default(),
        Reply::Always,
    )
    .await
    .expect("an ask prompts");
    assert_eq!(asked.item["allowForSession"], json!(true));
    assert!(asked.mapped.allow_for_session);
    assert_eq!(
        asked.mapped.always_patterns,
        vec![String::from("rm -rf build")]
    );
    assert!(matches!(asked.decision, Decision::Allowed));
    assert!(matches!(
        settled(session, "rm -rf build", &rules).await,
        Some(Decision::Allowed)
    ));
    assert!(settled(session, "rm -rf build2", &rules).await.is_none());
    assert!(settled(session, "rm -rf *", &rules).await.is_none());
    revoke_session_approvals(session);
}

#[tokio::test]
async fn a_session_answer_never_reaches_a_narrower_ask_or_any_deny() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let session = "session-offer-narrow";
    revoke_session_approvals(session);
    let broad = vec![organisation("*", "ask")];
    let _ = ask_once(
        session,
        "cat secrets/key",
        &broad,
        AskSeverity::default(),
        Reply::Always,
    )
    .await;
    let narrower = vec![
        organisation("*", "ask"),
        json!({ "permission": "bash", "pattern": "cat secrets/*", "action": "ask", "managed": true, "position": 2 }),
    ];
    assert!(
        settled(session, "cat secrets/key", &narrower)
            .await
            .is_none()
    );
    let denied = vec![
        organisation("*", "ask"),
        organisation("cat secrets/*", "deny"),
    ];
    assert!(matches!(
        settled(session, "cat secrets/key", &denied).await,
        Some(Decision::Denied(_))
    ));
    let agent_denied = vec![
        organisation("*", "ask"),
        json!({ "permission": "bash", "pattern": "cat *", "action": "deny" }),
    ];
    assert!(matches!(
        settled(session, "cat secrets/key", &agent_denied).await,
        Some(Decision::Denied(_))
    ));
    revoke_session_approvals(session);
}

#[tokio::test]
async fn ask_every_time_destructive_and_forced_asks_never_offer_the_session() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    for (label, rules, severity) in [
        (
            "every-time",
            vec![organisation("*", "ask_every_time")],
            AskSeverity::default(),
        ),
        (
            "destructive",
            vec![organisation("*", "ask")],
            AskSeverity {
                forced: false,
                destructive: true,
            },
        ),
        (
            "forced",
            vec![organisation("*", "allow")],
            AskSeverity {
                forced: true,
                destructive: true,
            },
        ),
    ] {
        let session = format!("session-offer-{label}");
        let asked = ask_once(
            &session,
            "rm -rf build",
            &rules,
            severity,
            Reply::Reject(None),
        )
        .await
        .expect("it prompts");
        assert_eq!(asked.item["allowForSession"], json!(false), "{label}");
        assert!(!asked.mapped.allow_for_session, "{label}");
        assert!(asked.mapped.always_patterns.is_empty(), "{label}");
    }
}

#[tokio::test]
async fn a_legacy_allow_for_session_rule_is_read_as_ask() {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let session = "session-offer-legacy";
    let rules = vec![organisation("*", "ask_allow_session")];
    let asked = ask_once(
        session,
        "ls",
        &rules,
        AskSeverity::default(),
        Reply::Reject(None),
    )
    .await
    .expect("it prompts");
    assert!(asked.mapped.allow_for_session);
    assert_eq!(asked.mapped.always_patterns, vec![String::from("ls")]);
}
