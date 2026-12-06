use serde_json::json;

use super::*;

#[test]
fn retention_is_opt_in_and_validated() {
    assert_eq!(parse_days(None).unwrap(), None);
    assert_eq!(parse_days(Some("30")).unwrap(), Some(30));
    for value in ["", "0", "-1", "forever", "36501"] {
        assert!(parse_days(Some(value)).is_err());
    }
}

#[test]
fn the_managed_retention_wins_over_the_environment_variable() {
    assert_eq!(resolve_days(Some(30), Some("90")).unwrap(), Some(30));
    assert_eq!(resolve_days(Some(30), None).unwrap(), Some(30));
    assert_eq!(resolve_days(Some(30), Some("forever")).unwrap(), Some(30));
}

#[test]
fn the_environment_variable_applies_when_no_managed_retention_is_set() {
    assert_eq!(resolve_days(None, Some("90")).unwrap(), Some(90));
    assert_eq!(resolve_days(None, None).unwrap(), None);
    assert!(resolve_days(None, Some("0")).is_err());
}

#[test]
fn an_out_of_range_managed_retention_falls_back_to_the_environment_variable() {
    assert_eq!(resolve_days(Some(0), Some("14")).unwrap(), Some(14));
    assert_eq!(resolve_days(Some(36501), None).unwrap(), None);
}

fn stored(workspace: &str, record: Value) -> StoredSession {
    StoredSession {
        workspace: workspace.to_owned(),
        record,
    }
}

fn doomed(records: &[StoredSession], live: &[&str], cutoff: u64) -> Vec<usize> {
    let live: HashSet<String> = live.iter().map(|id| (*id).to_owned()).collect();
    expired(&RetentionScan {
        records,
        live: &live,
        cutoff,
    })
}

#[test]
fn preserves_parents_of_recent_children_and_unknown_timestamps() {
    let mut records = vec![
        stored("project", json!({"id":"old","time":{"updated":1}})),
        stored(
            "project",
            json!({"id":"new","parentId":"old","time":{"updated":100}}),
        ),
    ];
    assert!(!doomed(&records, &[], 50).contains(&0));
    assert_eq!(doomed(&records, &[], 101), vec![0, 1]);
    records[1].record = json!({"id":"new","parentId":"old"});
    assert!(doomed(&records, &[], 101).is_empty());
}

#[test]
fn a_session_with_a_live_turn_lease_and_its_parents_are_kept() {
    let records = vec![
        stored("project", json!({"id":"parent","time":{"updated":1}})),
        stored(
            "project",
            json!({"id":"child","parentId":"parent","time":{"updated":1}}),
        ),
        stored("project", json!({"id":"other","time":{"updated":1}})),
    ];
    assert_eq!(doomed(&records, &["child"], 10), vec![2]);
    assert_eq!(doomed(&records, &[], 10), vec![0, 1, 2]);
}

#[test]
fn children_only_count_inside_their_own_workspace() {
    let records = vec![
        stored("a", json!({"id":"old","time":{"updated":1}})),
        stored(
            "b",
            json!({"id":"new","parentId":"old","time":{"updated":100}}),
        ),
    ];
    assert_eq!(doomed(&records, &[], 50), vec![0]);
}
