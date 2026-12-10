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
fn the_model_reads_the_class_sentence_for_an_organisation_denial() {
    assert_eq!(
        permission_denied_by(&organisation_denial("bash", "rm *")).to_string(),
        blocked_sentence(RefusalClass::Command)
    );
    assert_eq!(
        permission_denied_by(&agent_denial(crate::permission::DenialSource::Agent)).to_string(),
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

fn agent_denial(source: crate::permission::DenialSource) -> crate::permission::Denial {
    crate::permission::Denial {
        source,
        permission: String::from("edit"),
        pattern: String::from("*"),
    }
}

#[test]
fn an_organisation_denial_shows_people_only_the_plain_text() {
    for (permission, pattern) in [
        ("bash", "rm *"),
        ("webfetch", "*"),
        ("capability:file_delete", "*"),
    ] {
        let refused = permission_denied_by(&organisation_denial(permission, pattern));
        assert_ne!(refused.to_string(), organisation_refusal_text());
        assert_eq!(
            person_reason(&refused).as_deref(),
            Some(organisation_refusal_text())
        );
    }
}

#[test]
fn an_organisation_denial_carries_the_matched_rule_only_as_its_detail() {
    let refused = permission_denied_by(&organisation_denial("bash", "rm *"));
    assert_eq!(
        refusal_of(&refused),
        Some((
            RefusalSource::Organisation,
            Some(String::from(
                "Your organisation's policy does not allow bash \"rm *\"."
            ))
        ))
    );
    for spelling in ["capability:file_delete", "bash:file_delete"] {
        let refused = permission_denied_by(&organisation_denial(spelling, "*"));
        assert_eq!(
            refusal_of(&refused)
                .and_then(|(_, detail)| detail)
                .as_deref(),
            Some("Your organisation's policy does not allow deleting files.")
        );
    }
}

#[test]
fn the_model_never_reads_the_matched_rule() {
    let refused = permission_denied_by(&organisation_denial("bash", "rm -rf /secret*"));
    let model_text = refused.to_string();
    assert_eq!(model_text, blocked_sentence(RefusalClass::Command));
    assert!(!model_text.contains("secret"), "{model_text}");
    assert!(!model_text.contains("rm"), "{model_text}");
}

#[test]
fn every_class_has_a_sentence_that_never_names_a_tool_or_rule() {
    for class in RefusalClass::ALL {
        let sentence = blocked_sentence(class);
        assert!(sentence.contains("organisation"), "{sentence}");
        for hidden in ["bash", "capability:", "Tool:", "Pattern:", "*"] {
            assert!(!sentence.contains(hidden), "{class:?}: {sentence}");
        }
        if class != RefusalClass::NoShell && class != RefusalClass::ElevatedExecution {
            assert!(
                sentence.ends_with("tell the person what was blocked."),
                "{class:?}: {sentence}"
            );
        }
        assert!(!class_label(class).is_empty());
    }
    assert_eq!(
        blocked_sentence(RefusalClass::FileDelete),
        "Deleting files is blocked by your organisation, by any tool, shell, language or script. Do not try to reach it another way; if you cannot finish without it, tell the person what was blocked."
    );
    assert_eq!(
        blocked_sentence(RefusalClass::NoShell),
        "Running commands is turned off by your organisation; use the file tools."
    );
}

#[test]
fn a_permission_maps_to_its_class_whatever_the_spelling() {
    for (permission, pattern, class) in [
        ("capability:file_delete", "*", RefusalClass::FileDelete),
        ("bash:file_delete", "rm *", RefusalClass::FileDelete),
        ("edit", "*.env", RefusalClass::FileWrite),
        ("office_write", "*", RefusalClass::FileWrite),
        ("read", "*.env", RefusalClass::FileRead),
        ("webfetch", "https://x/*", RefusalClass::NetworkOutbound),
        ("bash", "*", RefusalClass::NoShell),
        ("bash", "git push*", RefusalClass::Command),
        ("control:read_only", "*", RefusalClass::ReadOnly),
        ("control:no_shell", "*", RefusalClass::NoShell),
        ("control:unanalysed", "*", RefusalClass::Opaque),
        ("crm_lookup", "*", RefusalClass::Tool),
    ] {
        assert_eq!(
            class_of_permission(permission, pattern),
            class,
            "{permission}"
        );
    }
}

#[test]
fn an_organisation_block_is_recognised_and_a_not_run_call_is_not() {
    let refused = permission_denied_by(&organisation_denial("capability:file_delete", "*"));
    let block = organisation_block_of(&refused).expect("an organisation block");
    assert_eq!(block.class, RefusalClass::FileDelete);
    assert_eq!(
        block.rule,
        Some(DeniedRule {
            permission: String::from("capability:file_delete"),
            pattern: String::from("*"),
        })
    );
    let gateway = anyhow::Error::new(crate::mcp_client::DispatchFailure::Denied);
    assert_eq!(
        organisation_block_of(&gateway).map(|block| block.class),
        Some(RefusalClass::Tool)
    );
    assert_eq!(
        organisation_block_of(&policy_denied(String::from("no"))).map(|block| block.class),
        Some(RefusalClass::NetworkOutbound)
    );
    assert!(organisation_block_of(&not_run_by_policy()).is_none());
    assert_eq!(not_run_by_policy().to_string(), NOT_RUN_BY_POLICY_MESSAGE);
    assert!(organisation_block_of(&permission_rejected(None)).is_none());
    assert!(
        organisation_block_of(&permission_denied_by(&agent_denial(
            crate::permission::DenialSource::Agent
        )))
        .is_none()
    );
}

#[test]
fn agent_and_built_in_denials_say_where_the_rule_came_from() {
    for (source, wire, expected) in [
        (
            crate::permission::DenialSource::Agent,
            RefusalSource::Agent,
            "Blocked by this agent's permissions: edit is not allowed.",
        ),
        (
            crate::permission::DenialSource::BuiltIn,
            RefusalSource::BuiltIn,
            "Blocked by a built-in permission rule: edit is not allowed.",
        ),
    ] {
        let refused = permission_denied_by(&agent_denial(source));
        assert_eq!(person_reason(&refused).as_deref(), Some(expected));
        assert_eq!(refusal_of(&refused), Some((wire, None)));
    }
}

#[test]
fn a_shown_rule_pattern_is_one_short_line() {
    let long = format!("rm {}\n\u{7}", "x".repeat(300));
    let detail = refusal_of(&permission_denied_by(&organisation_denial("bash", &long)))
        .and_then(|(_, detail)| detail)
        .unwrap_or_default();
    assert!(
        !detail.contains('\n') && !detail.contains('\u{7}'),
        "{detail}"
    );
    assert!(detail.chars().count() < 220, "{detail}");
}

#[test]
fn a_web_access_refusal_shows_the_plain_text_and_keeps_the_address_as_detail() {
    let text = "This organisation's web access policy does not permit facebook.com. Do not try to reach it another way.";
    let refused = policy_denied(String::from(text));
    assert_eq!(refused.to_string(), text);
    assert_eq!(
        person_reason(&refused).as_deref(),
        Some(organisation_refusal_text())
    );
    assert_eq!(
        refusal_of(&refused),
        Some((
            RefusalSource::Organisation,
            Some(String::from(
                "This organisation's web access policy does not permit facebook.com."
            ))
        ))
    );
    let plain = anyhow::anyhow!(crate::tools::web_gateway::WEB_ACCESS_DENIED_MESSAGE);
    assert_eq!(
        person_reason(&plain).as_deref(),
        Some("This organisation's web access policy does not permit that address.")
    );
    assert_eq!(refusal_of(&plain), None);
    assert_eq!(person_reason(&anyhow::anyhow!("file not found")), None);
}

#[test]
fn an_mcp_gateway_refusal_is_an_organisation_refusal() {
    let denied = anyhow::Error::new(crate::mcp_client::DispatchFailure::Denied);
    assert_eq!(
        person_reason(&denied).as_deref(),
        Some(organisation_refusal_text())
    );
    assert_eq!(
        refusal_of(&denied),
        Some((RefusalSource::Organisation, None))
    );
    let drift = anyhow::Error::new(crate::mcp_client::DispatchFailure::DefinitionDrift {
        wire_name: String::from("jira__create"),
    });
    assert!(matches!(
        refusal_of(&drift),
        Some((RefusalSource::Organisation, Some(_)))
    ));
    let outage = anyhow::Error::new(crate::mcp_client::DispatchFailure::Unavailable);
    assert_eq!(refusal_of(&outage), None);
}

#[test]
fn a_failed_tool_state_keeps_the_model_text_and_carries_the_plain_reason_and_detail() {
    let refused = permission_denied_by(&organisation_denial("bash", "rm *"));
    let state = failed_state(
        &serde_json::json!({ "command": "rm -rf /" }),
        &refused,
        serde_json::json!(1),
        2,
    );
    assert_eq!(state["status"], "error");
    assert_eq!(state["error"], blocked_sentence(RefusalClass::Command));
    assert_eq!(state["refusalClass"], "command");
    assert_eq!(state["failure"], "permission_denied");
    assert_eq!(state["reason"], organisation_refusal_text());
    assert_eq!(state["refusalSource"], "organisation");
    assert_eq!(
        state["policyDetail"],
        "Your organisation's policy does not allow bash \"rm *\"."
    );
    let agent = failed_state(
        &serde_json::json!({}),
        &permission_denied_by(&agent_denial(crate::permission::DenialSource::Agent)),
        serde_json::json!(1),
        2,
    );
    assert_eq!(agent["refusalSource"], "agent");
    assert!(agent.get("policyDetail").is_none(), "{agent}");
    assert!(agent.get("refusalClass").is_none(), "{agent}");
    let plain = failed_state(
        &serde_json::json!({}),
        &anyhow::anyhow!("boom"),
        serde_json::json!(1),
        2,
    );
    assert!(plain.get("reason").is_none(), "{plain}");
    assert!(plain.get("refusalSource").is_none(), "{plain}");
}

#[test]
fn every_refusal_source_has_its_wire_name() {
    for source in [
        RefusalSource::Organisation,
        RefusalSource::Agent,
        RefusalSource::BuiltIn,
    ] {
        assert_eq!(
            serde_json::to_value(source).expect("serialises"),
            serde_json::json!(refusal_source_wire(source))
        );
    }
}

#[test]
fn an_engine_too_old_refusal_reads_as_read_only_and_tells_the_person_to_update() {
    let denial = crate::permission::Denial {
        source: crate::permission::DenialSource::Organisation,
        permission: String::from(crate::capability::controls::ENGINE_TOO_OLD_PERMISSION),
        pattern: String::from("*"),
    };
    assert_eq!(
        class_of_permission(&denial.permission, &denial.pattern),
        RefusalClass::ReadOnly
    );
    assert_eq!(
        organisation_detail(&denial),
        crate::provision::ENGINE_UPDATE_REQUIRED_MESSAGE
    );
    let error = permission_denied_by(&denial);
    let block = organisation_block_of(&error).expect("an organisation block");
    assert_eq!(block.class, RefusalClass::ReadOnly);
}
