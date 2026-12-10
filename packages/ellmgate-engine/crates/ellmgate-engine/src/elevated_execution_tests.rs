use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_config::{
    ElevatedBinding, ElevatedExecution, ElevatedMode, PrivilegeEscalation,
};
use ellmgate_local_storage::privilege::{Privilege, PrivilegeKind};
use serde_json::json;

use super::test_state::Assumed;
use super::*;

const SUBJECT: &str = "user-1";
const THUMBPRINT: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

fn section(mode: ElevatedMode) -> ElevatedExecution {
    ElevatedExecution {
        mode,
        privilege_escalation: if mode == ElevatedMode::Refuse {
            PrivilegeEscalation::Deny
        } else {
            PrivilegeEscalation::Controls
        },
        bound_to: ElevatedBinding {
            subject: String::from(SUBJECT),
            device_key_thumbprint: Some(String::from(THUMBPRINT)),
        },
    }
}

fn elevated() -> Privilege {
    Privilege {
        elevated: true,
        kinds: vec![PrivilegeKind::Administrators, PrivilegeKind::FullToken],
    }
}

fn standard() -> Privilege {
    Privilege {
        elevated: false,
        kinds: Vec::new(),
    }
}

fn assessment(privilege: Privilege, effective: ElevatedMode) -> Assessment {
    Assessment {
        privilege,
        effective,
        source: Source::Policy,
    }
}

fn decide(
    elevated: bool,
    ready: bool,
    current: Option<&ElevatedExecution>,
    grant: GrantCheck,
) -> ElevatedMode {
    effective(&Inputs {
        elevated,
        config_ready: ready,
        section: current,
        grant: &grant,
    })
    .0
}

#[test]
fn no_managed_section_is_refuse_by_default() {
    assert_eq!(
        effective(&Inputs {
            elevated: true,
            config_ready: true,
            section: None,
            grant: &GrantCheck::Missing,
        }),
        (ElevatedMode::Refuse, Source::Default)
    );
}

#[test]
fn a_verified_grant_for_this_section_takes_effect() {
    for mode in [ElevatedMode::Allow, ElevatedMode::Approve] {
        let current = section(mode);
        assert_eq!(
            decide(
                true,
                true,
                Some(&current),
                GrantCheck::Verified(current.clone())
            ),
            mode
        );
    }
}

#[test]
fn an_elevated_engine_fails_closed_without_a_usable_grant_or_config() {
    let allow = section(ElevatedMode::Allow);
    assert_eq!(
        decide(true, true, Some(&allow), GrantCheck::Missing),
        ElevatedMode::Refuse
    );
    assert_eq!(
        decide(true, true, Some(&allow), GrantCheck::Invalid),
        ElevatedMode::Refuse
    );
    assert_eq!(
        decide(
            true,
            false,
            Some(&allow),
            GrantCheck::Verified(allow.clone())
        ),
        ElevatedMode::Refuse
    );
    let other = ElevatedExecution {
        bound_to: ElevatedBinding {
            subject: String::from("user-2"),
            device_key_thumbprint: Some(String::from(THUMBPRINT)),
        },
        ..allow.clone()
    };
    assert_eq!(
        decide(true, true, Some(&allow), GrantCheck::Verified(other)),
        ElevatedMode::Refuse
    );
}

#[test]
fn a_refusing_section_needs_no_grant() {
    let refuse = section(ElevatedMode::Refuse);
    assert_eq!(
        decide(true, false, Some(&refuse), GrantCheck::Missing),
        ElevatedMode::Refuse
    );
    assert_eq!(
        decide(false, true, Some(&refuse), GrantCheck::Missing),
        ElevatedMode::Refuse
    );
}

#[test]
fn refuse_withdraws_file_read_list_search_and_every_local_tool() {
    let refused = assessment(elevated(), ElevatedMode::Refuse);
    for tool in [
        "bash",
        "read",
        "glob",
        "grep",
        "list",
        "write",
        "edit",
        "apply_patch",
        "office_write",
        "task",
        "teammate",
        "remember",
        "skill",
        "crm_plugin_tool",
    ] {
        assert_eq!(floor_for(&refused, tool, false), Floor::Refuse, "{tool}");
        assert!(!offered(&refused, tool, false), "{tool}");
    }
}

#[test]
fn refuse_keeps_chat_gateway_tools_web_todo_question_and_recall() {
    let refused = assessment(elevated(), ElevatedMode::Refuse);
    for tool in [
        "question",
        "todowrite",
        "websearch",
        "webfetch",
        "session_search",
        "recall",
        "invalid",
    ] {
        assert_eq!(floor_for(&refused, tool, false), Floor::Pass, "{tool}");
    }
    assert_eq!(floor_for(&refused, "jira_search", true), Floor::Pass);
}

#[test]
fn approval_mode_asks_for_every_local_tool_and_allow_lifts_only_this_gate() {
    let approve = assessment(elevated(), ElevatedMode::Approve);
    for tool in ["bash", "read", "glob", "write"] {
        assert_eq!(floor_for(&approve, tool, false), Floor::Approve, "{tool}");
    }
    assert_eq!(floor_for(&approve, "websearch", false), Floor::Pass);
    let allow = assessment(elevated(), ElevatedMode::Allow);
    assert_eq!(floor_for(&allow, "bash", false), Floor::Pass);
}

#[test]
fn a_standard_engine_is_never_held_by_this_gate() {
    let standard = assessment(standard(), ElevatedMode::Refuse);
    assert_eq!(floor_for(&standard, "bash", false), Floor::Pass);
    assert_eq!(floor_for(&standard, "read", false), Floor::Pass);
}

#[test]
fn refuse_or_a_deny_setting_denies_escalation() {
    assert!(escalation_denied_by(Some(&section(ElevatedMode::Refuse))));
    assert!(!escalation_denied_by(Some(&section(ElevatedMode::Allow))));
    let deny = ElevatedExecution {
        privilege_escalation: PrivilegeEscalation::Deny,
        ..section(ElevatedMode::Allow)
    };
    assert!(escalation_denied_by(Some(&deny)));
}

#[test]
fn no_section_or_an_unreadable_section_denies_escalation() {
    assert!(escalation_denied_by(None));
    let unreadable = json!({ MANAGED_KEY: { "mode": "allow" } });
    assert!(escalation_denied_by(section_from(&unreadable).as_ref()));
    assert!(escalation_denied_by(section_from(&json!({})).as_ref()));
}

#[test]
fn the_managed_section_is_read_from_the_runtime_config() {
    let config = json!({ MANAGED_KEY: serde_json::to_value(section(ElevatedMode::Allow)).unwrap_or_default() });
    assert_eq!(section_from(&config), Some(section(ElevatedMode::Allow)));
    assert_eq!(
        section_from(&json!({ MANAGED_KEY: { "mode": "allow" } })),
        None
    );
    assert_eq!(section_from(&json!({})), None);
}

#[test]
fn the_status_reports_elevation_kinds_and_the_value_in_effect() {
    let status = status_of(&assessment(elevated(), ElevatedMode::Refuse));
    let wire = serde_json::to_value(&status).unwrap_or_default();
    assert_eq!(
        wire,
        json!({ "elevated": true, "kinds": ["administrators", "full_token"], "effective": "refuse" })
    );
}

#[tokio::test]
async fn a_refused_call_is_an_organisation_block_of_the_elevated_class() {
    let _assumed = Assumed::assessment(assessment(elevated(), ElevatedMode::Refuse));
    let refused = screen("/tmp/elevated-tests", "session-refused", "read", false)
        .await
        .expect("read is refused");
    let block =
        crate::tool_refusal::organisation_block_of(&refused).expect("an organisation block");
    assert_eq!(block.class, RefusalClass::ElevatedExecution);
    assert!(block.rule.is_none());
    let model_text = refused.to_string();
    assert!(model_text.contains("administrator rights"), "{model_text}");
    assert!(
        model_text.contains("Do not try another way"),
        "{model_text}"
    );
    let person = crate::tool_refusal::person_reason(&refused).unwrap_or_default();
    assert!(
        person.contains("Close Ellmgate and start it normally."),
        "{person}"
    );
    assert!(
        screen("/tmp/elevated-tests", "session-refused", "websearch", false)
            .await
            .is_none()
    );
}

#[tokio::test]
async fn approval_mode_fails_closed_where_nobody_can_answer() {
    let _assumed = Assumed::assessment(assessment(elevated(), ElevatedMode::Approve));
    let _headless = Assumed::headless();
    let refused = screen("/tmp/elevated-tests", "session-headless", "bash", false).await;
    assert!(refused.is_some());
}

#[test]
fn an_elevated_refusal_always_ends_the_turn() {
    let block = crate::tool_refusal::OrganisationBlock {
        class: RefusalClass::ElevatedExecution,
        rule: None,
    };
    let settings = crate::policy_block::BlockSettings {
        default: crate::policy_block::BlockMode::Continue,
        allow_policy_override: true,
        per_turn_limit: 10,
        per_session_limit: 10,
    };
    assert_eq!(
        crate::policy_block::mode_for(&settings, &block, &[]),
        crate::policy_block::BlockMode::EndTurn
    );
}

#[test]
fn the_engine_tool_refusal_wording_comes_from_the_shared_class_source() {
    let contract: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../platform-core/src/schemas/policy-refusal-classes.json"
    ))
    .unwrap_or_default();
    let entry = contract["classes"]
        .as_array()
        .and_then(|classes| {
            classes
                .iter()
                .find(|entry| entry["id"] == "elevated_execution")
        })
        .cloned()
        .unwrap_or_default();
    assert_eq!(
        crate::tool_refusal::blocked_sentence(RefusalClass::ElevatedExecution),
        entry["sentence"].as_str().unwrap_or("missing")
    );
    assert_eq!(
        crate::tool_refusal::elevated_person_text(),
        entry["personText"].as_str().unwrap_or("missing")
    );
    assert_eq!(
        crate::tool_refusal::class_label(RefusalClass::ElevatedExecution),
        entry["label"].as_str().unwrap_or("missing")
    );
}

#[test]
fn detection_in_tests_is_standard_unless_assumed() {
    assert!(!privilege().elevated);
    let _assumed = Assumed::privilege(elevated());
    assert!(privilege().elevated);
}

#[test]
fn ending_a_session_forgets_that_it_was_announced() {
    let session = "ses_forget_announced";
    mark_announced_for_test(session);
    assert!(announced_for_test(session));
    forget_session(session);
    assert!(!announced_for_test(session));
}

struct ExtensionLookup;

impl crate::tool_seam::ExtensionToolHooks for ExtensionLookup {
    fn run_tool(
        &self,
        _name: &str,
        _args: &serde_json::Value,
        _ctx: &crate::tools::ToolContext,
    ) -> Option<anyhow::Result<crate::tools::ToolResult>> {
        None
    }

    fn kept_when_elevation_refused(&self) -> &'static [&'static str] {
        &["extension_lookup"]
    }
}

#[test]
fn refuse_keeps_an_extension_tool_only_when_its_extension_declares_it_kept() {
    let community = crate::tool_seam::CommunityToolHooks;
    assert!(!kept_when_refused_with(&community, "extension_lookup"));
    assert!(kept_when_refused_with(&ExtensionLookup, "extension_lookup"));
    assert!(!kept_when_refused_with(&ExtensionLookup, "bash"));
    assert!(kept_when_refused_with(&community, "recall"));
    assert!(!kept_when_refused("extension_lookup"));
}
