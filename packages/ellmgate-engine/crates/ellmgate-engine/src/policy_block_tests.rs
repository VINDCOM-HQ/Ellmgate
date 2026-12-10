use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::session::PolicyHoldReason;
use serde_json::{Value, json};

use super::*;
use crate::permission::{Denial, DenialSource};

fn organisation_denial(permission: &str, pattern: &str) -> anyhow::Error {
    crate::tool_refusal::permission_denied_by(&Denial {
        source: DenialSource::Organisation,
        permission: permission.to_string(),
        pattern: pattern.to_string(),
    })
}

fn refused(error: anyhow::Error) -> anyhow::Result<crate::tools::ToolResult> {
    Err(error)
}

fn settings(default: BlockMode, per_turn: u32, per_session: u32) -> BlockSettings {
    BlockSettings {
        default,
        allow_policy_override: false,
        per_turn_limit: per_turn,
        per_session_limit: per_session,
    }
}

fn managed_deny(permission: &str, pattern: &str, on_block: Option<&str>) -> Value {
    let mut rule = json!({
        "permission": permission,
        "pattern": pattern,
        "action": "deny",
        "managed": true,
    });
    if let (Some(on_block), Some(map)) = (on_block, rule.as_object_mut()) {
        map.insert(String::from("onBlock"), json!(on_block));
    }
    rule
}

fn block_of(error: &anyhow::Error) -> OrganisationBlock {
    crate::tool_refusal::organisation_block_of(error).expect("an organisation block")
}

#[test]
fn without_console_settings_an_older_console_falls_back_to_ending_the_turn() {
    let missing = BlockSettings::from_section(None);
    assert_eq!(missing, BlockSettings::WITHOUT_CONSOLE_SETTINGS);
    assert_eq!(missing.default, BlockMode::EndTurn);
    assert!(!missing.allow_policy_override);
    assert_eq!(missing.per_turn_limit, DEFAULT_PER_TURN_LIMIT);
    assert_eq!(missing.per_session_limit, DEFAULT_PER_SESSION_LIMIT);
    let partial = BlockSettings::from_section(Some(&json!({ "perTurnLimit": 4 })));
    assert_eq!(partial.default, BlockMode::EndTurn);
    assert_eq!(partial.per_turn_limit, 4);
    assert_eq!(partial.per_session_limit, DEFAULT_PER_SESSION_LIMIT);
    assert_eq!(
        BlockSettings::from_section(Some(&json!("end_turn"))),
        BlockSettings::WITHOUT_CONSOLE_SETTINGS
    );
}

#[test]
fn the_console_settings_are_read_and_limits_kept_in_range() {
    let read = BlockSettings::from_section(Some(&json!({
        "default": "end_turn",
        "allowPolicyOverride": true,
        "perTurnLimit": 0,
        "perSessionLimit": 99,
    })));
    assert_eq!(read.default, BlockMode::EndTurn);
    assert!(read.allow_policy_override);
    assert_eq!(read.per_turn_limit, 1);
    assert_eq!(read.per_session_limit, 10);
    let unknown = BlockSettings::from_section(Some(&json!({ "default": "pause" })));
    assert_eq!(unknown.default, BlockMode::EndTurn);
}

#[test]
fn a_policy_on_block_counts_only_when_overrides_are_allowed() {
    let error = organisation_denial("capability:file_delete", "*");
    let ruleset = vec![managed_deny(
        "capability:file_delete",
        "*",
        Some("continue"),
    )];
    let closed = settings(BlockMode::EndTurn, 2, 5);
    assert_eq!(
        mode_for(&closed, &block_of(&error), &ruleset),
        BlockMode::EndTurn
    );
    let open = BlockSettings {
        allow_policy_override: true,
        ..closed
    };
    assert_eq!(
        mode_for(&open, &block_of(&error), &ruleset),
        BlockMode::Continue
    );
    let inherit = vec![managed_deny("capability:file_delete", "*", Some("inherit"))];
    assert_eq!(
        mode_for(&open, &block_of(&error), &inherit),
        BlockMode::EndTurn
    );
}

#[test]
fn end_turn_wins_when_several_denying_sources_match() {
    let error = organisation_denial("bash:file_delete", "rm *");
    let open = BlockSettings {
        allow_policy_override: true,
        ..settings(BlockMode::Continue, 2, 5)
    };
    let mixed = vec![
        managed_deny("capability:file_delete", "rm *", Some("continue")),
        managed_deny("capability:file_delete", "*", Some("end_turn")),
        managed_deny("capability:network_outbound", "*", Some("continue")),
    ];
    assert_eq!(
        mode_for(&open, &block_of(&error), &mixed),
        BlockMode::EndTurn
    );
    let only_continue = vec![
        managed_deny("capability:file_delete", "rm *", Some("continue")),
        managed_deny("capability:network_outbound", "*", Some("end_turn")),
    ];
    assert_eq!(
        mode_for(&open, &block_of(&error), &only_continue),
        BlockMode::Continue
    );
    let unmanaged = vec![json!({
        "permission": "capability:file_delete",
        "pattern": "*",
        "action": "deny",
        "onBlock": "end_turn",
    })];
    assert_eq!(
        mode_for(&open, &block_of(&error), &unmanaged),
        BlockMode::Continue
    );
}

#[test]
fn in_end_turn_mode_the_first_organisation_block_ends_the_turn() {
    let session_id = "sn_policy_end_turn";
    reset_for_test(session_id);
    let mut turn = TurnBlocks::begin(
        settings(BlockMode::EndTurn, 2, 5),
        "/tmp/policy-block",
        session_id,
        session_id.into(),
    );
    assert_eq!(turn.absorb(&[]), None);
    observe_result(
        session_id,
        &refused(organisation_denial("capability:file_delete", "*")),
    );
    let end = turn.absorb(&[]).expect("the turn ends");
    assert_eq!(end.reason, PolicyHoldReason::PolicyBlocked);
    assert_eq!(end.class, RefusalClass::FileDelete);
    assert_eq!(end.finish_reason(), "policy_blocked");
    assert!(!end.hold(1).acknowledgement_required);
    reset_for_test(session_id);
}

#[test]
fn in_continue_mode_every_block_counts_whatever_the_class_or_spelling() {
    let session_id = "sn_policy_continue";
    reset_for_test(session_id);
    let mut turn = TurnBlocks::begin(
        settings(BlockMode::Continue, 3, 10),
        "/tmp/policy-block",
        session_id,
        session_id.into(),
    );
    observe_result(
        session_id,
        &refused(organisation_denial("bash:file_delete", "rm *")),
    );
    assert_eq!(turn.absorb(&[]), None);
    observe_result(
        session_id,
        &refused(organisation_denial("capability:file_delete", "*")),
    );
    assert_eq!(turn.absorb(&[]), None);
    observe_result(
        session_id,
        &refused(organisation_denial("capability:network_outbound", "*")),
    );
    let end = turn.absorb(&[]).expect("the per-turn limit ends the turn");
    assert_eq!(end.reason, PolicyHoldReason::PolicyBlockLimit);
    assert_eq!(end.class, RefusalClass::NetworkOutbound);
    assert_eq!(end.finish_reason(), "policy_block_limit");
    reset_for_test(session_id);
}

#[test]
fn a_rejected_approval_and_an_agent_denial_do_not_count() {
    let session_id = "sn_policy_not_counted";
    reset_for_test(session_id);
    let mut turn = TurnBlocks::begin(
        settings(BlockMode::EndTurn, 1, 1),
        "/tmp/policy-block",
        session_id,
        session_id.into(),
    );
    observe_result(
        session_id,
        &refused(crate::tool_refusal::permission_rejected(None)),
    );
    observe_result(
        session_id,
        &refused(crate::tool_refusal::permission_denied_by(&Denial {
            source: DenialSource::Agent,
            permission: String::from("bash"),
            pattern: String::from("*"),
        })),
    );
    observe_result(
        session_id,
        &refused(crate::tool_refusal::not_run_by_policy()),
    );
    assert_eq!(turn.absorb(&[]), None);
    assert_eq!(session_block_count(session_id), 0);
    reset_for_test(session_id);
}

#[tokio::test]
async fn the_session_limit_holds_the_session_and_records_a_repeated_block() {
    let session_id = "sn_policy_session_limit";
    let directory = "/tmp/policy-block-session-limit";
    reset_for_test(session_id);
    let mut events = crate::event_hub::subscribe();
    let limits = settings(BlockMode::Continue, 10, 3);
    for _ in 0..2 {
        let mut turn = TurnBlocks::begin(limits, directory, session_id, session_id.into());
        observe_result(
            session_id,
            &refused(organisation_denial("capability:package_install", "*")),
        );
        assert_eq!(turn.absorb(&[]), None);
    }
    let mut turn = TurnBlocks::begin(limits, directory, session_id, session_id.into());
    observe_result(
        session_id,
        &refused(organisation_denial("capability:package_install", "*")),
    );
    let end = turn.absorb(&[]).expect("the session limit ends the turn");
    assert_eq!(end.reason, PolicyHoldReason::SessionLimit);
    assert!(end.hold(1).acknowledgement_required);
    let repeated = std::iter::from_fn(|| events.try_recv().ok())
        .find(|notice| {
            notice.directory == directory
                && notice.kind == Some(crate::event_kind::EventKind::PolicyRepeatedBlock)
        })
        .expect("a policy.repeated_block event");
    assert!(repeated.frame.is_none(), "the audit event is internal");
    let properties = &repeated.payload["properties"];
    assert_eq!(properties["sessionId"], session_id);
    assert_eq!(properties["class"], "package_install");
    assert_eq!(properties["blocks"], 3);
    assert_eq!(properties["limit"], 3);
    reset_for_test(session_id);
}

#[test]
fn a_subagents_policy_end_ends_the_parents_turn() {
    let parent = "sn_policy_parent";
    reset_for_test(parent);
    let mut turn = TurnBlocks::begin(
        settings(BlockMode::EndTurn, 2, 5),
        "/tmp/policy-block",
        parent,
        parent.into(),
    );
    let child_end = TurnEnd {
        reason: PolicyHoldReason::PolicyBlocked,
        class: RefusalClass::ArbitraryCode,
    };
    hand_to_parent_for_test(parent, child_end);
    assert_eq!(turn.absorb(&[]), Some(child_end));
    reset_for_test(parent);
}

#[test]
fn a_stored_hold_round_trips_and_a_broken_one_is_ignored() {
    let end = TurnEnd {
        reason: PolicyHoldReason::SessionLimit,
        class: RefusalClass::ReadOnly,
    };
    let hold = end.hold(1_700_000_000_000);
    let record = json!({ HOLD_FIELD: hold_record(&hold) });
    assert_eq!(hold_of(&record), Some(hold));
    assert_eq!(
        hold_of(&json!({ HOLD_FIELD: { "class": "unknown", "at": 1, "reason": "session_limit" } })),
        None
    );
    assert_eq!(hold_of(&json!({})), None);
}

#[test]
fn ending_a_session_forgets_its_blocks_hand_over_and_count() {
    let session = "ses_forget_policy_blocks";
    reset_for_test(session);
    observe_result(session, &refused(organisation_denial("bash", "rm *")));
    hand_to_parent_for_test(
        session,
        TurnEnd {
            reason: PolicyHoldReason::PolicyBlocked,
            class: RefusalClass::FileDelete,
        },
    );
    add_session_block(session);
    assert!(holds_state_for_test(session));
    forget_session(session);
    assert!(!holds_state_for_test(session));
    assert_eq!(session_block_count(session), 0);
}
