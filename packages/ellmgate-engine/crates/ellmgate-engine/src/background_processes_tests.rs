use ellmgate_engine_api::block::RefusalClass;

use super::tests_support::detached_survivors;
use super::*;
use crate::policy_block::{BlockMode, BlockSettings, TurnBlocks};
use crate::tool_refusal::OrganisationBlock;

fn stop_all(session_id: &str) {
    for process in list(session_id) {
        stop(session_id, &process.id);
    }
}

#[test]
fn a_session_keeps_at_most_eight_background_processes_and_stops_the_ninth() {
    let session_id = "sn_background_cap";
    stop_all(session_id);
    for _ in 0..max_per_session() {
        let recorded = record(session_id, "server", detached_survivors());
        assert!(matches!(recorded, Recorded::Kept { .. }), "{recorded:?}");
    }
    assert_eq!(list(session_id).len(), max_per_session());
    let over = record(session_id, "one too many", detached_survivors());
    assert_eq!(over, Recorded::OverCap);
    assert!(over.note().contains("the most allowed"), "{}", over.note());
    assert!(over.note().contains("stopped"));
    assert_eq!(list(session_id).len(), max_per_session());
    assert!(
        list("sn_background_cap_other").is_empty(),
        "the cap and the list are per session"
    );
    stop_all(session_id);
    assert!(list(session_id).is_empty());
}

#[test]
fn a_kept_background_process_is_described_by_its_note() {
    let session_id = "sn_background_note";
    let recorded = record(session_id, "watch\nthe tests", detached_survivors());
    let Recorded::Kept { id } = &recorded else {
        panic!("kept");
    };
    assert!(id.starts_with("bp_"));
    assert!(recorded.note().contains(id.as_str()));
    let listed = list(session_id);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].description, "watch the tests");
    assert!(stop(session_id, id));
    assert!(!stop(session_id, id));
}

fn block() -> OrganisationBlock {
    OrganisationBlock {
        class: RefusalClass::FileDelete,
        rule: None,
    }
}

#[test]
fn an_organisation_block_never_ends_a_background_process_in_either_mode() {
    for (mode, session_id) in [
        (BlockMode::EndTurn, "sn_background_end_turn"),
        (BlockMode::Continue, "sn_background_continue"),
    ] {
        crate::policy_block::reset_for_test(session_id);
        let recorded = record(session_id, "server", detached_survivors());
        let Recorded::Kept { id } = recorded else {
            panic!("kept");
        };
        let settings = BlockSettings {
            default: mode,
            ..BlockSettings::WITHOUT_CONSOLE_SETTINGS
        };
        let mut turn =
            TurnBlocks::begin(settings, "/tmp/background", session_id, session_id.into());
        turn.observe(&block(), mode);
        turn.observe(&block(), mode);
        assert!(turn.ended().is_some(), "{mode:?}");
        assert!(!crate::abort::turn_stopped(session_id));
        let listed = list(session_id);
        assert_eq!(listed.len(), 1, "{mode:?}");
        assert_eq!(listed[0].id, id);
        assert!(stop(session_id, &id));
        crate::policy_block::reset_for_test(session_id);
    }
}

#[test]
fn the_cap_comes_from_the_policy_contract() {
    assert_eq!(max_per_session(), 8);
    assert_eq!(
        max_per_session(),
        crate::capability::controls::background_process_cap()
    );
}

#[test]
fn background_processes_no_session_owns_are_stopped_at_once() {
    let survivors = detached_survivors();
    let recorded = stop_unowned(&survivors);
    assert_eq!(recorded, Recorded::Unowned);
    assert!(recorded.note().contains("stopped"), "{}", recorded.note());
    let started = std::time::Instant::now();
    while survivors.running() {
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

#[test]
fn a_command_at_the_cap_has_its_survivors_stopped_whatever_its_class() {
    let session_id = "sn_background_cap_any_class";
    stop_all(session_id);
    for _ in 0..max_per_session() {
        let kept = record(session_id, "server", detached_survivors());
        assert!(matches!(kept, Recorded::Kept { .. }));
    }
    let survivors = detached_survivors();
    let pid = survivors.pid();
    assert_eq!(
        record(session_id, "self-forking daemon", survivors),
        Recorded::OverCap
    );
    assert!(
        list(session_id)
            .iter()
            .all(|process| process.pid != u64::from(pid))
    );
    assert_eq!(list(session_id).len(), max_per_session());
    stop_all(session_id);
}
