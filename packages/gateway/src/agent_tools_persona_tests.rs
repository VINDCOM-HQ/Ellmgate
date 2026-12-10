use super::persona::{
    PersonaGate, REJECTED_MESSAGE, persona_denied_message, persona_gate, unapproved_message,
};
use crate::admin::{PermissionRule, PersonaPermissions};
use crate::persona_tool_rules::PersonaToolRules;
use crate::tool_approval::gate::Answer;

fn persona(entries: &[(&str, &str)]) -> PersonaToolRules {
    let permission: PersonaPermissions = entries
        .iter()
        .map(|(key, action)| {
            (
                (*key).to_string(),
                PermissionRule::Action((*action).to_string()),
            )
        })
        .collect();
    PersonaToolRules::from_permissions(&permission)
}

#[test]
fn an_mcp_call_the_persona_denies_is_refused_with_a_message_naming_the_tool() {
    let rules = persona(&[("*", "deny")]);
    let refused = persona_gate(Some(&rules), "lookup_find", r#"{"q":"x"}"#)
        .expect_err("persona deny refuses the call");
    assert_eq!(refused.to_string(), persona_denied_message("lookup_find"));
    assert_eq!(
        persona_denied_message("lookup_find"),
        "The lookup_find tool is denied by this agent's permissions."
    );
}

#[test]
fn an_mcp_call_the_persona_does_not_deny_goes_on_to_the_other_gates() {
    let rules = persona(&[("lookup_find", "deny")]);
    assert_eq!(
        persona_gate(Some(&rules), "lookup_list", "{}").expect("allowed"),
        PersonaGate::Proceed
    );
    assert_eq!(
        persona_gate(None, "lookup_find", "{}").expect("no persona"),
        PersonaGate::Proceed
    );
}

#[test]
fn an_ask_rule_asks_and_says_whether_the_session_may_be_approved() {
    assert_eq!(
        persona_gate(
            Some(&persona(&[("lookup_find", "ask_every_time")])),
            "lookup_find",
            "{}"
        )
        .expect("asks"),
        PersonaGate::Ask {
            session_approval: false
        }
    );
    assert_eq!(
        persona_gate(
            Some(&persona(&[("lookup_*", "ask_allow_session")])),
            "lookup_find",
            "{}"
        )
        .expect("asks"),
        PersonaGate::Ask {
            session_approval: true
        }
    );
}

#[test]
fn a_refused_approval_tells_the_model_why_without_running_the_tool() {
    assert_eq!(
        unapproved_message(Answer::Denied, "lookup_find"),
        REJECTED_MESSAGE
    );
    assert_eq!(
        unapproved_message(Answer::Abandoned, "lookup_find"),
        REJECTED_MESSAGE
    );
    assert!(unapproved_message(Answer::TimedOut, "lookup_find").contains("not approved in time"));
    assert!(
        unapproved_message(Answer::Unavailable, "lookup_find").contains("could not be requested")
    );
}

fn body_of(source: &str, entry: &str) -> String {
    source
        .replace("\r\n", "\n")
        .split(entry)
        .nth(1)
        .and_then(|rest| rest.split("\n    }\n").next())
        .unwrap_or_else(|| panic!("{entry}"))
        .to_string()
}

fn compact(source: &str) -> String {
    source.split_whitespace().collect()
}

#[test]
fn every_gateway_tool_dispatch_is_preceded_by_its_persona_check() {
    let call_tool = body_of(
        include_str!("agent_tools.rs"),
        "    pub async fn call_tool(",
    );
    let branches: [&[&str]; 3] = [
        &["self.call_mcp_tool(registry, wire_name, arguments)"],
        &["registry.call_tool(wire_name, arguments, &executor)"],
        &[
            ".call_web_tool(wire_name, prepared, &gated.rule_key)",
            ".call_agent_tool(",
        ],
    ];
    let mut checked_from = 0;
    for branch in branches {
        let first = call_tool
            .find(branch[0])
            .unwrap_or_else(|| panic!("{}", branch[0]));
        assert!(
            compact(&call_tool[checked_from..first]).contains("self.persona.authorise"),
            "no persona check before {}",
            branch[0]
        );
        checked_from = branch
            .iter()
            .map(|dispatch| {
                call_tool
                    .find(dispatch)
                    .unwrap_or_else(|| panic!("{dispatch}"))
            })
            .max()
            .unwrap_or(first);
    }
    let task = body_of(
        include_str!("agent_tools.rs"),
        "    pub async fn call_task_tool_streaming(",
    );
    let task = compact(&task);
    let check = task.find("self.persona.authorise").expect("task check");
    let dispatch = task.find("self.admin").expect("task dispatch");
    assert!(check < dispatch);
}

#[test]
fn a_caller_that_cannot_be_asked_is_refused_with_approval_required() {
    let ask_person = body_of(
        include_str!("agent_tools_persona.rs"),
        "    async fn ask_person(",
    );
    let refused = ask_person
        .find("Err(anyhow::Error::new(ApprovalRequired))")
        .expect("fails closed");
    let asked = ask_person
        .find("approvals.ask(ask, channel)")
        .expect("asks");
    assert!(
        refused < asked,
        "the closed refusal comes before any prompt"
    );
}
