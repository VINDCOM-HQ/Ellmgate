use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::harness::{
    HarnessTriggerAction, HarnessTriggerEvent, HarnessTriggerOutcome, HarnessTriggerRanEvent,
    TriggerResult,
};
use serde_json::json;

use super::{Listing, MAX_RESULTS, Newest};
use crate::harness_triggers::history::Stored;

fn result(session_id: &str, name: &str, created_at: u64) -> TriggerResult {
    TriggerResult {
        ran: HarnessTriggerRanEvent {
            result_id: format!("tr_{name}"),
            session_id: session_id.to_string(),
            root_session_id: None,
            event: HarnessTriggerEvent::BeforeFinish,
            action: HarnessTriggerAction::RunScript,
            name: name.to_string(),
            outcome: HarnessTriggerOutcome::Passed,
            exit_code: None,
            child_session_id: None,
        },
        created_at: Timestamp::from_millis(created_at),
        message_id: None,
    }
}

fn names(results: &[TriggerResult]) -> Vec<String> {
    results.iter().map(|found| found.ran.name.clone()).collect()
}

fn offered(results: Vec<TriggerResult>) -> Vec<TriggerResult> {
    let mut newest = Newest::default();
    for found in results {
        newest.offer(found);
    }
    newest.oldest_first()
}

#[test]
fn results_across_the_tree_come_oldest_first() {
    let ordered = offered(vec![
        result("sn_root", "root-late", 30),
        result("sn_root", "root-early", 10),
        result("sn_child", "child", 20),
        result("sn_root", "root-same-time-first", 40),
        result("sn_root", "root-same-time-second", 40),
    ]);
    assert_eq!(
        names(&ordered),
        [
            "root-early",
            "child",
            "root-late",
            "root-same-time-first",
            "root-same-time-second"
        ]
    );
}

#[test]
fn only_the_newest_results_are_kept_past_the_cap() {
    let many: Vec<TriggerResult> = (0..MAX_RESULTS + 7)
        .rev()
        .map(|index| result("sn_root", &format!("r{index:04}"), index as u64))
        .collect();
    let kept = offered(many);
    assert_eq!(MAX_RESULTS, 200);
    assert_eq!(kept.len(), MAX_RESULTS);
    assert_eq!(kept[0].ran.name, "r0007");
    assert_eq!(
        kept[MAX_RESULTS - 1].ran.name,
        format!("r{:04}", MAX_RESULTS + 6)
    );
}

#[test]
fn the_newest_are_kept_when_they_come_first() {
    let many: Vec<TriggerResult> = (0..MAX_RESULTS + 7)
        .map(|index| result("sn_root", &format!("r{index:04}"), index as u64))
        .collect();
    let kept = offered(many);
    assert_eq!(kept.len(), MAX_RESULTS);
    assert_eq!(kept[0].ran.name, "r0007");
}

const SAVED: &str = "tr_01ka2czh01001g000000000000";
const UNSAVED: &str = "tr_01ka2czh01002g000000000000";

fn found(result_id: &str, name: &str, created_ms: u64, after: &str) -> Stored {
    Stored {
        properties: json!({
            "resultId": result_id,
            "sessionId": "sn_root",
            "event": "before_finish",
            "action": "run_script",
            "name": name,
            "outcome": "passed",
        }),
        created_ms,
        after: Some(after.to_string()),
    }
}

#[test]
fn a_result_held_by_a_running_step_is_listed_once_whether_or_not_it_is_stored() {
    let held = vec![
        (
            String::from(SAVED),
            found(SAVED, "lint", 10, "mg_held_after"),
        ),
        (
            String::from(UNSAVED),
            found(UNSAVED, "test", 11, "mg_held_after"),
        ),
    ];
    let mut listing = Listing::new("sn_root", held);
    listing.add_stored(&found(SAVED, "lint", 10, "mg_stored_after"));
    let listed = listing.finish();
    assert_eq!(names(&listed), ["lint", "test"]);
    assert_eq!(
        listed
            .iter()
            .map(|entry| entry.ran.result_id.as_str())
            .collect::<Vec<_>>(),
        [SAVED, UNSAVED]
    );
    assert_eq!(listed[0].message_id.as_deref(), Some("mg_stored_after"));
}

#[test]
fn a_listing_without_held_results_lists_what_is_stored() {
    let mut listing = Listing::new("sn_root", Vec::new());
    listing.add_stored(&found(SAVED, "lint", 10, "mg_after"));
    assert_eq!(names(&listing.finish()), ["lint"]);
}
