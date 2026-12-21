use super::*;
use serde_json::json;

async fn recv_matching(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
    event_type: &str,
) -> Option<Value> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }
        let Ok(Ok(event)) = tokio::time::timeout(remaining, receiver.recv()).await else {
            return None;
        };
        let is_match = event.payload.get("type").and_then(Value::as_str) == Some(event_type)
            && event
                .payload
                .get("properties")
                .and_then(|p| p.get("sessionId"))
                .and_then(Value::as_str)
                == Some(session_id);
        if is_match {
            return Some(event.payload);
        }
    }
}

async fn ask_reply_always_and_check_persisted(
    test_id: &str,
    permission: &str,
    pattern: &str,
    always: &[String],
    is_mcp: bool,
) -> (Decision, String) {
    let _guard = APPROVAL_TEST_LOCK.lock().await;
    let directory = format!("/tmp/permission-test-{test_id}");
    let session_id = format!("session-{test_id}");

    let dir_for_task = directory.clone();
    let sess_for_task = session_id.clone();
    let perm_for_task = permission.to_string();
    let pattern_for_task = pattern.to_string();
    let always_for_task = always.to_vec();
    let session_rule =
        vec![json!({ "permission": permission, "pattern": "*", "action": "ask_allow_session" })];
    let handle = tokio::spawn(async move {
        ask_with_metadata(
            &dir_for_task,
            &sess_for_task,
            &perm_for_task,
            &[pattern_for_task],
            &always_for_task,
            &session_rule,
            is_mcp,
        )
        .await
    });

    let mut request_id = None;
    for _ in 0..1000 {
        if let Some(item) = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str()))
        {
            request_id = item.get("id").and_then(Value::as_str).map(String::from);
            break;
        }
        tokio::task::yield_now().await;
    }
    let request_id = request_id.expect("permission request never appeared in pending list");

    respond(&directory, &request_id, Reply::Always).expect("a session reply is accepted");
    let decision = handle.await.expect("ask task panicked");

    let approved = approved_snapshot(&session_id);
    assert!(
        approved
            .iter()
            .all(|entry| entry.get("pattern").and_then(Value::as_str) != Some("*"))
    );
    let post_action = evaluate(permission, "another target", &[&approved]);
    (decision, post_action)
}

#[tokio::test]
async fn reply_always_on_mcp_request_does_not_persist_blanket_star() {
    let (decision, post_action) = ask_reply_always_and_check_persisted(
        "mcp-blanket",
        "some_mcp_tool",
        "any-arg-shape",
        &[String::from("*")],
        true,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    assert_eq!(post_action, "ask");
}

#[tokio::test]
async fn reply_always_on_bash_capability_does_not_persist_blanket_star() {
    let (decision, post_action) = ask_reply_always_and_check_persisted(
        "bash-blanket",
        "bash:file_delete",
        "rm -rf /tmp/blanket-test-x",
        &[String::from("*")],
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    assert_eq!(post_action, "ask");
}

#[tokio::test]
async fn reply_always_on_bash_capability_persists_only_the_exact_command() {
    let scoped = "rm -rf /tmp/scoped-*";
    let (decision, post_action) = ask_reply_always_and_check_persisted(
        "bash-scoped",
        "bash:file_delete",
        "rm -rf /tmp/scoped-x",
        &[String::from(scoped)],
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    assert_eq!(post_action, "ask");
}

#[tokio::test]
async fn reply_always_on_ordinary_permission_persists_only_the_exact_target() {
    let (decision, post_action) = ask_reply_always_and_check_persisted(
        "edit-ordinary",
        "edit",
        "some/file.ts",
        &[String::from("*")],
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    assert_eq!(post_action, "ask");
}

#[tokio::test]
async fn allow_on_audited_permission_emits_enterprise_allowed_event() {
    let session_id = "audit-allow-edit";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "edit", "action": "allow", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "edit",
        &[String::from("some/file.ts")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.allowed").await;
    assert!(
        event.is_some(),
        "expected enterprise.permission.allowed to be emitted"
    );
}

#[tokio::test]
async fn allow_on_read_glob_grep_and_list_emits_an_allowed_event() {
    for permission in ["read", "glob", "grep", "list"] {
        let session_id = format!("audit-allow-{permission}");
        let mut receiver = crate::event_hub::subscribe();
        let ruleset = vec![json!({ "permission": permission, "action": "allow", "pattern": "*" })];
        let decision = ask_with_metadata(
            "/tmp/audit-test",
            &session_id,
            permission,
            &[String::from("some/file.ts")],
            &[],
            &ruleset,
            false,
        )
        .await;
        assert!(matches!(decision, Decision::Allowed));
        let event =
            recv_matching(&mut receiver, &session_id, "enterprise.permission.allowed").await;
        assert!(
            event.is_some(),
            "an allowed {permission} decision must be audited"
        );
    }
}

#[tokio::test]
async fn allow_on_an_unlisted_permission_emits_no_allowed_event() {
    let session_id = "audit-allow-todowrite";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "todowrite", "action": "allow", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "todowrite",
        &[String::from("*")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.allowed").await;
    assert!(
        event.is_none(),
        "a permission outside the audited list stays silent"
    );
}

#[tokio::test]
async fn allow_on_mcp_request_emits_allowed_event_even_when_unaudited_by_name() {
    let session_id = "audit-allow-mcp";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "some_mcp_tool", "action": "allow", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "some_mcp_tool",
        &[String::from("*")],
        &[],
        &ruleset,
        true,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.allowed").await;
    assert!(
        event.is_some(),
        "MCP tool allow decisions are always audited regardless of name"
    );
}

#[tokio::test]
async fn deny_emits_enterprise_denied_event() {
    let session_id = "audit-deny";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "edit", "action": "deny", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "edit",
        &[String::from("some/file.ts")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.denied").await;
    assert!(
        event.is_some(),
        "expected enterprise.permission.denied to be emitted"
    );
    let matched_rule = event
        .unwrap()
        .get("properties")
        .and_then(|p| p.get("matchedRule"))
        .and_then(Value::as_str)
        .map(String::from);
    assert_eq!(
        matched_rule,
        Some(
            serde_json::to_string(
                &json!({ "permission": "edit", "action": "deny", "pattern": "*" })
            )
            .unwrap()
        ),
        "the denied event must carry the exact matched rule, not just the action"
    );
}

#[tokio::test]
async fn allow_event_carries_the_matched_rule() {
    let session_id = "audit-allow-matched-rule";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "bash", "action": "allow", "pattern": "echo *" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "bash",
        &[String::from("echo hi")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Allowed));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.allowed").await;
    let matched_rule = event
        .and_then(|e| {
            e.get("properties")
                .and_then(|p| p.get("matchedRule"))
                .cloned()
        })
        .and_then(|v| v.as_str().map(String::from));
    assert_eq!(
        matched_rule,
        Some(
            serde_json::to_string(
                &json!({ "permission": "bash", "action": "allow", "pattern": "echo *" })
            )
            .unwrap()
        )
    );
}

#[tokio::test]
async fn deny_matching_the_agent_ruleset_is_attributed_to_the_agent_not_policy() {
    let session_id = "audit-deny-agent-sourced";
    let mut receiver = crate::event_hub::subscribe();
    let rule = json!({ "permission": "edit", "action": "deny", "pattern": "*" });
    let ruleset = vec![rule.clone()];
    let agent_ruleset = vec![rule];
    let decision = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/audit-test",
        session_id,
        permission: "edit",
        patterns: &[String::from("some/file.ts")],
        always: &[],
        ruleset: &ruleset,
        is_mcp: false,
        agent_ruleset: Some(&agent_ruleset),
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    let event = recv_matching(&mut receiver, session_id, "agent.permission.denied").await;
    assert!(
        event.is_some(),
        "a deny rule present in the agent's own ruleset must emit agent.permission.denied, not enterprise.permission.denied"
    );
}

#[tokio::test]
async fn deny_absent_from_the_agent_ruleset_is_attributed_to_policy() {
    let session_id = "audit-deny-policy-sourced";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "edit", "action": "deny", "pattern": "*" })];
    let agent_ruleset: Vec<Value> =
        vec![json!({ "permission": "edit", "action": "ask", "pattern": "*" })];
    let decision = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/audit-test",
        session_id,
        permission: "edit",
        patterns: &[String::from("some/file.ts")],
        always: &[],
        ruleset: &ruleset,
        is_mcp: false,
        agent_ruleset: Some(&agent_ruleset),
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.denied").await;
    assert!(
        event.is_some(),
        "a deny rule absent from the agent's own ruleset must still emit enterprise.permission.denied"
    );
}

#[tokio::test]
async fn deny_with_no_agent_ruleset_supplied_defaults_to_policy_attribution() {
    let session_id = "audit-deny-no-agent-ruleset";
    let mut receiver = crate::event_hub::subscribe();
    let ruleset = vec![json!({ "permission": "edit", "action": "deny", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        session_id,
        "edit",
        &[String::from("some/file.ts")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.denied").await;
    assert!(event.is_some());
}

#[tokio::test]
async fn shell_agnostic_delete_intent_denies_a_default_protected_path_with_an_empty_ruleset() {
    let session_id = "audit-deny-intent-protected-path";
    let mut receiver = crate::event_hub::subscribe();
    let normalised =
        crate::shell_parser::normalise_command("rm .pypirc", crate::shell_parser::Shell::Bash);
    let decision = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/audit-test",
        session_id,
        permission: "bash",
        patterns: &[String::from("rm .pypirc")],
        always: &[],
        ruleset: &[],
        is_mcp: false,
        agent_ruleset: None,
        normalised: Some(&normalised),
        severity: AskSeverity::default(),
    })
    .await;
    assert!(
        matches!(decision, Decision::Denied(_)),
        "an empty ruleset must still deny a delete intent against a default protected path"
    );
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.denied").await;
    assert!(
        event.is_some(),
        "expected enterprise.permission.denied to be emitted"
    );
    let matched_rule = event
        .unwrap()
        .get("properties")
        .and_then(|p| p.get("matchedRule"))
        .and_then(Value::as_str)
        .map(String::from);
    assert_eq!(
        matched_rule,
        Some(serde_json::to_string(&json!({ "permission": "*", "intent": "delete", "pathPattern": ".pypirc", "pattern": "*", "action": "deny" })).unwrap()),
        "the denied event must carry the synthetic protected-path rule that actually matched"
    );
}

#[tokio::test]
async fn shell_agnostic_intent_denial_is_attributed_to_the_agent_when_the_rule_is_agent_sourced() {
    let session_id = "audit-deny-intent-agent-sourced";
    let mut receiver = crate::event_hub::subscribe();
    let normalised = crate::shell_parser::normalise_command(
        "tee secrets/out.txt",
        crate::shell_parser::Shell::Bash,
    );
    let rule = json!({ "permission": "bash", "intent": "write", "pathPattern": "secrets/*", "pattern": "*", "action": "deny" });
    let ruleset = vec![rule.clone()];
    let agent_ruleset = vec![rule];
    let decision = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/audit-test",
        session_id,
        permission: "bash",
        patterns: &[String::from("tee secrets/out.txt")],
        always: &[],
        ruleset: &ruleset,
        is_mcp: false,
        agent_ruleset: Some(&agent_ruleset),
        normalised: Some(&normalised),
        severity: AskSeverity::default(),
    })
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    let event = recv_matching(&mut receiver, session_id, "agent.permission.denied").await;
    assert!(
        event.is_some(),
        "an intent-matched deny rule present in the agent's own ruleset must attribute to the agent, not enterprise policy"
    );
}

#[tokio::test]
async fn shell_agnostic_exec_only_intent_falls_through_to_literal_pattern_matching() {
    let session_id = "audit-allow-intent-exec-fallthrough";
    let mut receiver = crate::event_hub::subscribe();
    let normalised =
        crate::shell_parser::normalise_command("git status", crate::shell_parser::Shell::Bash);
    let ruleset = vec![json!({ "permission": "bash", "pattern": "git *", "action": "allow" })];
    let decision = ask_with_agent_ruleset(AskRequest {
        directory: "/tmp/audit-test",
        session_id,
        permission: "bash",
        patterns: &[String::from("git status")],
        always: &[],
        ruleset: &ruleset,
        is_mcp: false,
        agent_ruleset: None,
        normalised: Some(&normalised),
        severity: AskSeverity::default(),
    })
    .await;
    assert!(
        matches!(decision, Decision::Allowed),
        "an exec-only intent (git has no delete/write/read/network/env classification) must not block the literal allow rule from applying"
    );
    let event = recv_matching(&mut receiver, session_id, "enterprise.permission.allowed").await;
    assert!(event.is_some());
}

#[tokio::test]
async fn reject_via_reply_emits_enterprise_rejected_event() {
    let test_id = "audit-reject";
    let session_id = format!("session-{test_id}");
    let directory = format!("/tmp/permission-test-{test_id}");
    let mut receiver = crate::event_hub::subscribe();

    let dir_for_task = directory.clone();
    let sess_for_task = session_id.clone();
    let handle = tokio::spawn(async move {
        ask_with_metadata(
            &dir_for_task,
            &sess_for_task,
            "edit",
            &[String::from("reject-via-reply-event-test.ts")],
            &[String::from("*")],
            &[],
            false,
        )
        .await
    });

    let mut request_id = None;
    for _ in 0..1000 {
        if let Some(item) = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str()))
        {
            request_id = item.get("id").and_then(Value::as_str).map(String::from);
            break;
        }
        tokio::task::yield_now().await;
    }
    let request_id = request_id.expect("permission request never appeared in pending list");
    respond(&directory, &request_id, Reply::Reject(None)).expect("a rejection is accepted");
    assert!(matches!(handle.await.unwrap(), Decision::Rejected(None)));

    let event = recv_matching(&mut receiver, &session_id, "enterprise.permission.rejected").await;
    assert!(
        event.is_some(),
        "expected enterprise.permission.rejected to be emitted"
    );
}

#[tokio::test]
async fn reject_with_reason_carries_message_through_to_decision_and_denial_tracker() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    crate::denial_tracker::clear_for_test();
    let test_id = "audit-reject-with-reason";
    let session_id = format!("session-{test_id}");
    let directory = format!("/tmp/permission-test-{test_id}");

    let dir_for_task = directory.clone();
    let sess_for_task = session_id.clone();
    let handle = tokio::spawn(async move {
        ask_with_metadata(
            &dir_for_task,
            &sess_for_task,
            "edit",
            &[String::from("reject-me.ts")],
            &[String::from("*")],
            &[],
            false,
        )
        .await
    });

    let mut request_id = None;
    for _ in 0..1000 {
        if let Some(item) = list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str()))
        {
            request_id = item.get("id").and_then(Value::as_str).map(String::from);
            break;
        }
        tokio::task::yield_now().await;
    }
    let request_id = request_id.expect("permission request never appeared in pending list");
    respond(
        &directory,
        &request_id,
        Reply::Reject(Some(String::from("please use approach B instead"))),
    )
    .expect("a rejection is accepted");
    match handle.await.unwrap() {
        Decision::Rejected(Some(message)) => {
            assert_eq!(message, "please use approach B instead");
        }
        other => panic!("expected Decision::Rejected(Some(..)), got {other:?}"),
    }

    let tracked = crate::denial_tracker::list();
    let found = tracked
        .iter()
        .find(|denial| denial.pattern == "reject-me.ts");
    assert_eq!(
        found.and_then(|denial| denial.message.as_deref()),
        Some("please use approach B instead"),
        "the user's typed rejection reason must reach the denial tracker, not just the model-facing error"
    );
}

#[test]
fn rejection_error_message_formats_with_and_without_reason() {
    assert_eq!(
        rejection_error_message(None),
        "The user rejected permission to use this specific tool call."
    );
    assert_eq!(
        rejection_error_message(Some("try a smaller diff")),
        "The user rejected permission to use this specific tool call with the following feedback: try a smaller diff"
    );
}

#[test]
fn build_reply_from_body_attaches_message_only_to_reject() {
    assert!(matches!(
        build_reply_from_body(&json!({ "reply": "reject", "message": "no thanks" })),
        Some(Reply::Reject(Some(message))) if message == "no thanks"
    ));
    assert!(matches!(
        build_reply_from_body(&json!({ "reply": "reject" })),
        Some(Reply::Reject(None))
    ));
    assert!(matches!(
        build_reply_from_body(&json!({ "reply": "once", "message": "ignored" })),
        Some(Reply::Once)
    ));
    assert!(matches!(
        build_reply_from_body(&json!({ "reply": "always" })),
        Some(Reply::Always)
    ));
    assert!(build_reply_from_body(&json!({})).is_none());
    assert!(build_reply_from_body(&json!({ "reply": "not-a-real-reply" })).is_none());
}

#[tokio::test]
async fn approve_once_emits_enterprise_approved_event() {
    let (decision, session_id, mut receiver) = {
        let test_id = "audit-approve-once";
        let session_id = format!("session-{test_id}");
        let directory = format!("/tmp/permission-test-{test_id}");
        let receiver = crate::event_hub::subscribe();

        let dir_for_task = directory.clone();
        let sess_for_task = session_id.clone();
        let handle = tokio::spawn(async move {
            ask_with_metadata(
                &dir_for_task,
                &sess_for_task,
                "edit",
                &[String::from("approve-me.ts")],
                &[],
                &[],
                false,
            )
            .await
        });

        let mut request_id = None;
        for _ in 0..1000 {
            if let Some(item) = list().into_iter().find(|item| {
                item.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str())
            }) {
                request_id = item.get("id").and_then(Value::as_str).map(String::from);
                break;
            }
            tokio::task::yield_now().await;
        }
        let request_id = request_id.expect("permission request never appeared in pending list");
        respond(&directory, &request_id, Reply::Once).expect("a single approval is accepted");
        (handle.await.unwrap(), session_id, receiver)
    };
    assert!(matches!(decision, Decision::Allowed));
    let event = recv_matching(&mut receiver, &session_id, "enterprise.permission.approved").await;
    assert!(
        event.is_some(),
        "expected enterprise.permission.approved to be emitted"
    );
}

#[tokio::test]
async fn a_managed_deny_carries_the_rule_it_came_from() {
    let ruleset =
        vec![json!({ "permission": "bash", "action": "deny", "pattern": "rm *", "managed": true })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        "deny-names-rule",
        "bash",
        &[String::from("rm -rf build")],
        &[],
        &ruleset,
        false,
    )
    .await;
    let Decision::Denied(denial) = decision else {
        panic!("expected a denial, got {decision:?}");
    };
    assert_eq!(
        denial,
        Denial {
            source: DenialSource::Organisation,
            permission: String::from("bash"),
            pattern: String::from("rm *"),
        }
    );
}

#[tokio::test]
async fn an_unmanaged_deny_is_reported_as_a_built_in_rule() {
    let ruleset = vec![json!({ "permission": "edit", "action": "deny", "pattern": "*" })];
    let decision = ask_with_metadata(
        "/tmp/audit-test",
        "deny-built-in",
        "edit",
        &[String::from("a.ts")],
        &[],
        &ruleset,
        false,
    )
    .await;
    assert!(
        matches!(&decision, Decision::Denied(denial) if denial.source == DenialSource::BuiltIn),
        "{decision:?}"
    );
}
