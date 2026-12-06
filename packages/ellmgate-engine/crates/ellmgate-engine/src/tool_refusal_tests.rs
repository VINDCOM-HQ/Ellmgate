use super::*;

#[test]
fn each_refusal_carries_its_closed_failure_and_feedback() {
    assert_eq!(
        failure_of(&permission_denied_by(&organisation_denial("bash", "*"))),
        (ToolFailure::PermissionDenied, None)
    );
    assert_eq!(
        failure_of(&permission_rejected(Some("use the staging bucket"))),
        (
            ToolFailure::PermissionRejected,
            Some(String::from("use the staging bucket"))
        )
    );
    assert_eq!(
        failure_of(&permission_rejected(None)),
        (ToolFailure::PermissionRejected, None)
    );
    assert_eq!(
        failure_of(&question_dismissed()),
        (ToolFailure::QuestionDismissed, None)
    );
    assert_eq!(
        failure_of(&policy_denied(String::from("not permitted"))),
        (ToolFailure::PolicyDenied, None)
    );
}

#[test]
fn an_ordinary_error_is_an_error_even_when_its_text_looks_like_a_denial() {
    assert_eq!(
        failure_of(&anyhow::anyhow!("permission denied (os error 13)")),
        (ToolFailure::Error, None)
    );
    assert_eq!(
        failure_of(&anyhow::anyhow!("The user rejected permission")),
        (ToolFailure::Error, None)
    );
}

#[test]
fn an_mcp_policy_refusal_is_a_policy_denial() {
    let error = anyhow::Error::new(crate::mcp_client::DispatchFailure::Denied);
    assert_eq!(failure_of(&error), (ToolFailure::PolicyDenied, None));
    let outage = anyhow::Error::new(crate::mcp_client::DispatchFailure::Unavailable);
    assert_eq!(failure_of(&outage), (ToolFailure::Error, None));
}

#[test]
fn the_model_still_reads_the_same_text() {
    assert_eq!(
        permission_denied_by(&organisation_denial("bash", "rm *")).to_string(),
        POLICY_DENIAL_MESSAGE
    );
    assert_eq!(
        permission_rejected(Some("no")).to_string(),
        crate::permission::rejection_error_message(Some("no"))
    );
    assert_eq!(question_dismissed().to_string(), QUESTION_DISMISSED_MESSAGE);
}

#[test]
fn every_failure_has_its_wire_name() {
    for failure in [
        ToolFailure::Error,
        ToolFailure::PermissionRejected,
        ToolFailure::PermissionDenied,
        ToolFailure::QuestionDismissed,
        ToolFailure::PolicyDenied,
    ] {
        assert_eq!(
            serde_json::to_value(failure).expect("serialises"),
            serde_json::json!(failure_wire(failure))
        );
    }
}

fn organisation_denial(permission: &str, pattern: &str) -> crate::permission::Denial {
    crate::permission::Denial {
        source: crate::permission::DenialSource::Organisation,
        permission: String::from(permission),
        pattern: String::from(pattern),
    }
}

#[test]
fn a_console_deny_rule_is_named_for_people_while_the_model_keeps_its_text() {
    let refused = permission_denied_by(&organisation_denial("bash", "rm *"));
    assert_eq!(refused.to_string(), POLICY_DENIAL_MESSAGE);
    assert_eq!(
        person_reason(&refused).as_deref(),
        Some("Blocked by your organisation's policy: bash \"rm *\" is not allowed.")
    );
    let blanket = permission_denied_by(&organisation_denial("webfetch", "*"));
    assert_eq!(
        person_reason(&blanket).as_deref(),
        Some("Blocked by your organisation's policy: webfetch is not allowed.")
    );
}

#[test]
fn agent_and_built_in_denials_say_where_the_rule_came_from() {
    for (source, expected) in [
        (
            crate::permission::DenialSource::Agent,
            "Blocked by this agent's permissions: edit is not allowed.",
        ),
        (
            crate::permission::DenialSource::BuiltIn,
            "Blocked by a built-in permission rule: edit is not allowed.",
        ),
    ] {
        let denial = crate::permission::Denial {
            source,
            permission: String::from("edit"),
            pattern: String::from("*"),
        };
        assert_eq!(
            person_reason(&permission_denied_by(&denial)).as_deref(),
            Some(expected)
        );
    }
}

#[test]
fn a_shown_rule_pattern_is_one_short_line() {
    let long = format!("rm {}\n\u{7}", "x".repeat(300));
    let reason = person_reason(&permission_denied_by(&organisation_denial("bash", &long)))
        .unwrap_or_default();
    assert!(
        !reason.contains('\n') && !reason.contains('\u{7}'),
        "{reason}"
    );
    assert!(reason.chars().count() < 220, "{reason}");
}

#[test]
fn model_directed_sentences_stay_out_of_the_person_facing_reason() {
    let text = "This organisation's web access policy does not permit facebook.com. Do not try to reach it another way.";
    let refused = policy_denied(String::from(text));
    assert_eq!(refused.to_string(), text);
    assert_eq!(
        person_reason(&refused).as_deref(),
        Some("This organisation's web access policy does not permit facebook.com.")
    );
    let plain = anyhow::anyhow!(crate::tools::web_gateway::WEB_ACCESS_DENIED_MESSAGE);
    assert_eq!(
        person_reason(&plain).as_deref(),
        Some("This organisation's web access policy does not permit that address.")
    );
    assert_eq!(person_reason(&anyhow::anyhow!("file not found")), None);
}

#[test]
fn a_failed_tool_state_keeps_the_model_text_and_adds_the_person_facing_reason() {
    let refused = permission_denied_by(&organisation_denial("bash", "rm *"));
    let state = failed_state(
        &serde_json::json!({ "command": "rm -rf /" }),
        &refused,
        serde_json::json!(1),
        2,
    );
    assert_eq!(state["status"], "error");
    assert_eq!(state["error"], POLICY_DENIAL_MESSAGE);
    assert_eq!(state["failure"], "permission_denied");
    assert_eq!(
        state["reason"],
        "Blocked by your organisation's policy: bash \"rm *\" is not allowed."
    );
    let plain = failed_state(
        &serde_json::json!({}),
        &anyhow::anyhow!("boom"),
        serde_json::json!(1),
        2,
    );
    assert!(plain.get("reason").is_none(), "{plain}");
}
