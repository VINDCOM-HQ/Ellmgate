use super::{
    TASK_TOOL, WEB_FETCH_TOOL, WEB_SEARCH_TOOL, authorise_listed, managed_tool_offered,
    managed_tools_to_definitions, not_offered_message,
};
use crate::admin::ManagedAgentTool;
use crate::routes::chat::key_tool_allowlist::KeyToolAllowance;

fn offered(names: &[&str]) -> Vec<crate::providers::ToolDefinition> {
    managed_tools_to_definitions(
        names
            .iter()
            .map(|name| ManagedAgentTool {
                name: (*name).to_string(),
                description: format!("{name} tool"),
                parameters: serde_json::json!({ "type": "object" }),
                policy_rules: Vec::new(),
            })
            .collect(),
    )
}

#[test]
fn only_a_tool_the_console_offered_can_be_called() {
    let managed = offered(&["webfetch"]);
    assert!(managed_tool_offered(&managed, "webfetch"));
    assert!(!managed_tool_offered(&managed, "websearch"));
    assert!(!managed_tool_offered(&managed, TASK_TOOL));
}

#[test]
fn nothing_is_callable_when_the_console_offered_no_tools() {
    assert!(!managed_tool_offered(&[], "webfetch"));
    assert!(!managed_tool_offered(&[], TASK_TOOL));
}

#[test]
fn a_refused_call_names_the_tool_without_internal_detail() {
    assert_eq!(
        not_offered_message("webfetch"),
        "The webfetch tool is not available in this conversation."
    );
}

#[test]
fn a_model_invented_call_to_a_tool_off_the_key_allowlist_is_refused_at_execution() {
    let managed = offered(&[WEB_SEARCH_TOOL, WEB_FETCH_TOOL, TASK_TOOL]);
    let allowance = KeyToolAllowance::from_entries(&[WEB_FETCH_TOOL]);
    for name in [WEB_SEARCH_TOOL, TASK_TOOL, "github__delete_repo", "bash"] {
        let refused = authorise_listed(Some(&allowance), name).expect_err(name);
        assert_eq!(refused.to_string(), not_offered_message(name));
    }
    assert!(managed_tool_offered(&managed, WEB_SEARCH_TOOL));
    assert!(authorise_listed(Some(&allowance), WEB_FETCH_TOOL).is_ok());
}

#[test]
fn a_caller_without_a_key_allowance_is_governed_by_what_was_offered() {
    assert!(authorise_listed(None, WEB_SEARCH_TOOL).is_ok());
}

#[test]
fn every_execution_entry_point_checks_the_key_allowlist_first() {
    let source = include_str!("agent_tools.rs").replace("\r\n", "\n");
    for (entry, checked) in [
        (
            "pub async fn call_tool(",
            "authorise_listed(self.allowance.as_ref(), wire_name)?;",
        ),
        (
            "pub async fn call_task_tool_streaming(",
            "authorise_listed(self.allowance.as_ref(), TASK_TOOL)?;",
        ),
    ] {
        let body = source.split(entry).nth(1).expect(entry);
        let check = body.find(checked).expect(checked);
        let dispatch = body.find("self.admin").expect("dispatch");
        assert!(check < dispatch, "{entry} checks before dispatching");
        assert!(
            body.find("registry")
                .is_none_or(|registry| check < registry),
            "{entry} checks before any registry"
        );
    }
}

#[test]
fn only_a_managed_web_tool_call_takes_the_web_data_protection_scan_instead_of_the_argument_scan() {
    use super::dispatches_to_managed_web_tool;
    assert!(dispatches_to_managed_web_tool(
        false,
        false,
        WEB_SEARCH_TOOL
    ));
    assert!(dispatches_to_managed_web_tool(false, false, WEB_FETCH_TOOL));
    assert!(!dispatches_to_managed_web_tool(
        true,
        false,
        WEB_SEARCH_TOOL
    ));
    assert!(!dispatches_to_managed_web_tool(false, true, WEB_FETCH_TOOL));
    assert!(!dispatches_to_managed_web_tool(false, false, TASK_TOOL));
    assert!(!dispatches_to_managed_web_tool(
        false,
        false,
        "github_search"
    ));
}

#[test]
fn every_web_caller_runs_the_outbound_web_scan() {
    let service = include_str!("web/service.rs");
    let tools = include_str!("agent_tools.rs");
    assert!(
        !service.contains("scan_outbound:"),
        "a web caller must not be able to skip the outbound data protection scan"
    );
    assert!(!service.contains("caller.scan_outbound"));
    assert!(!tools.contains("scan_outbound:"));
}

#[test]
fn the_agentic_loop_leaves_managed_web_tool_arguments_to_the_web_scan() {
    let agentic = include_str!("routes/chat/streaming/agentic.rs");
    assert!(agentic.contains("runs_managed_web_tool("));
}

#[test]
fn every_managed_entry_point_checks_the_organisation_policy_on_each_call_before_the_persona_and_dispatch()
 {
    let source = include_str!("agent_tools.rs").replace("\r\n", "\n");
    for (entry, checked) in [
        (
            "pub async fn call_tool(",
            "let policy = self.managed_policy.gate(wire_name, arguments)?;",
        ),
        (
            "pub async fn call_task_tool_streaming(",
            "let policy = self.managed_policy.gate(TASK_TOOL, arguments)?;",
        ),
    ] {
        let body = source.split(entry).nth(1).expect(entry);
        let offered = body.find("self.offers_managed_tool(").expect("offered");
        let check = body.find(checked).expect(checked);
        let persona = body[offered..]
            .find(".authorise_with(PersonaCall::managed(")
            .map(|at| at + offered)
            .expect("persona");
        let dispatch = body.find("self.admin").expect("dispatch");
        assert!(offered < check, "{entry} checks the offer first");
        assert!(
            check < persona,
            "{entry} checks the policy before the persona"
        );
        assert!(
            check < dispatch,
            "{entry} checks the policy before dispatching"
        );
    }
}

#[test]
fn a_remembered_session_approval_is_scoped_to_both_the_persona_and_the_organisation_policy() {
    use super::approval_fingerprint;
    use crate::admin::{ManagedToolPolicyRule, PermissionRule, PersonaPermissions};
    use crate::managed_tool_policy::ManagedToolPolicy;
    use crate::persona_tool_rules::PersonaToolRules;

    let policy = |action: &str| {
        ManagedToolPolicy::from_tools(&[ManagedAgentTool {
            name: WEB_FETCH_TOOL.to_string(),
            description: String::new(),
            parameters: serde_json::json!({ "type": "object" }),
            policy_rules: vec![ManagedToolPolicyRule {
                permission: WEB_FETCH_TOOL.to_string(),
                pattern: "*".to_string(),
                action: action.to_string(),
            }],
        }])
    };
    let persona = |action: &str| {
        let permission: PersonaPermissions = [(
            WEB_FETCH_TOOL.to_string(),
            PermissionRule::Action(action.to_string()),
        )]
        .into_iter()
        .collect();
        PersonaToolRules::from_permissions(&permission)
    };
    let base = approval_fingerprint(Some(&persona("ask")), &policy("ask_allow_session"));
    assert_eq!(
        base,
        approval_fingerprint(Some(&persona("ask")), &policy("ask_allow_session"))
    );
    assert_ne!(
        base,
        approval_fingerprint(Some(&persona("ask")), &policy("ask"))
    );
    assert_ne!(
        base,
        approval_fingerprint(Some(&persona("allow")), &policy("ask_allow_session"))
    );
    assert_ne!(
        base,
        approval_fingerprint(None, &policy("ask_allow_session"))
    );
}
