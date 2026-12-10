use ellmgate_engine_api::block::{FinishReason, RefusalClass};

use super::*;

#[test]
fn every_refusal_class_has_a_label_in_the_shared_contract() {
    for class in RefusalClass::ALL {
        assert_ne!(
            action_label(Some(class)),
            UNNAMED_ACTION,
            "{} has no label",
            class.as_str()
        );
    }
}

#[test]
fn a_known_class_reads_as_the_contract_label() {
    assert_eq!(
        action_label(Some(RefusalClass::FileDelete)),
        "deleting files"
    );
    assert_eq!(
        action_label(Some(RefusalClass::NoShell)),
        "running commands"
    );
}

#[test]
fn an_unknown_class_is_an_unnamed_action() {
    assert_eq!(action_label(None), "an action");
}

#[test]
fn a_turn_the_policy_ended_names_the_class_and_asks_for_a_review() {
    assert_eq!(
        policy_stop_notice(FinishReason::PolicyBlocked, Some(RefusalClass::FileDelete)),
        Some(String::from(
            "Your organisation's policy blocked deleting files. The agent stopped so you can review."
        ))
    );
}

#[test]
fn a_turn_ended_at_the_block_limit_says_it_was_blocked_again() {
    assert_eq!(
        policy_stop_notice(FinishReason::PolicyBlockLimit, None),
        Some(String::from(
            "Your organisation's policy blocked an action again, so the agent stopped."
        ))
    );
}

#[test]
fn other_finish_reasons_have_no_notice() {
    for reason in [
        FinishReason::Stop,
        FinishReason::Length,
        FinishReason::ToolCalls,
        FinishReason::ContentFilter,
        FinishReason::Unknown,
    ] {
        assert_eq!(policy_stop_notice(reason, None), None);
    }
}

#[test]
fn the_session_hold_names_the_class_and_never_a_rule() {
    let text = session_hold_notice(Some(RefusalClass::NetworkOutbound));
    assert!(text.contains("network access"), "{text}");
    assert!(text.contains("several times in this chat"), "{text}");
    assert!(!text.contains('"'), "{text}");
}

#[test]
fn no_policy_text_uses_an_em_or_en_dash() {
    let mut texts = vec![
        session_hold_notice(None),
        String::from(ENGINE_UPDATE_REQUIRED_MESSAGE),
    ];
    for reason in [FinishReason::PolicyBlocked, FinishReason::PolicyBlockLimit] {
        texts.extend(policy_stop_notice(reason, None));
    }
    for text in texts {
        assert!(
            !text.contains('\u{2014}') && !text.contains('\u{2013}'),
            "{text}"
        );
    }
}
