use std::collections::BTreeSet;

use super::*;

const OURS_DEAD: &str = "S-1-15-2-1-2-3-4-5-6-7";
const OURS_LIVE: &str = "S-1-15-2-11-12-13-14-15-16-17";
const OTHER_USER_ELLMGATE: &str = "S-1-15-2-21-22-23-24-25-26-27";
const FOREIGN_VENDOR: &str = "S-1-15-2-31-32-33-34-35-36-37";

fn owned(sids: &[&str]) -> BTreeSet<String> {
    sids.iter().map(|sid| sid.to_string()).collect()
}

fn list(sids: &[&'static str]) -> Vec<&'static str> {
    sids.to_vec()
}

fn as_sid(entry: &&str) -> Option<String> {
    Some(entry.to_string())
}

#[test]
fn spawns_in_flight_refuse_the_gc() {
    assert!(ensure_no_spawns_in_flight(true).is_err());
    assert!(ensure_no_spawns_in_flight(false).is_ok());
}

#[test]
fn foreign_entries_survive_even_when_their_profile_is_gone() {
    let plan = plan_owned_gc(
        list(&[FOREIGN_VENDOR, OURS_DEAD]),
        &owned(&[OURS_DEAD]),
        as_sid,
        |_| false,
    );
    assert_eq!(plan.keep, list(&[FOREIGN_VENDOR]));
    assert_eq!(plan.removed, 1);
}

#[test]
fn live_ellmgate_entries_of_other_users_survive() {
    let plan = plan_owned_gc(
        list(&[OTHER_USER_ELLMGATE, OURS_LIVE]),
        &owned(&[OURS_LIVE]),
        as_sid,
        |_| false,
    );
    assert!(plan.keep.contains(&OTHER_USER_ELLMGATE));
}

#[test]
fn our_live_entries_survive_and_our_dead_entries_are_removed() {
    let plan = plan_owned_gc(
        list(&[OURS_LIVE, OURS_DEAD, FOREIGN_VENDOR]),
        &owned(&[OURS_LIVE, OURS_DEAD]),
        as_sid,
        |sid| sid == OURS_LIVE,
    );
    assert_eq!(plan.keep, list(&[OURS_LIVE, FOREIGN_VENDOR]));
    assert_eq!(plan.removed, 1);
    assert!(plan.needs_rewrite());
}

#[test]
fn an_entry_that_cannot_be_named_is_kept() {
    let plan = plan_owned_gc(
        list(&[OURS_DEAD]),
        &owned(&[OURS_DEAD]),
        |_| None,
        |_| false,
    );
    assert_eq!(plan.keep, list(&[OURS_DEAD]));
    assert!(!plan.needs_rewrite());
}

#[test]
fn an_empty_ownership_record_removes_nothing() {
    let plan = plan_owned_gc(
        list(&[OURS_DEAD, FOREIGN_VENDOR]),
        &BTreeSet::new(),
        as_sid,
        |_| false,
    );
    assert_eq!(plan.removed, 0);
    assert!(!plan.needs_rewrite());
}

#[test]
fn the_record_keeps_only_live_owned_sids() {
    let record = remaining_owned(&owned(&[OURS_LIVE, OURS_DEAD]), |sid| sid == OURS_LIVE);
    assert_eq!(record, owned(&[OURS_LIVE]));
}

#[test]
fn the_ownership_record_round_trips_and_ignores_junk() {
    let text = format!("{OURS_LIVE}\r\nnot a sid\n\nS-1-5-18\n{OURS_DEAD}\n{OURS_LIVE}\n");
    let parsed = parse_owned(&text);
    assert_eq!(parsed, owned(&[OURS_LIVE, OURS_DEAD]));
    assert_eq!(parse_owned(&render_owned(&parsed)), parsed);
}

#[test]
fn appcontainer_sid_shape_is_strict() {
    assert!(is_appcontainer_sid(OURS_LIVE));
    assert!(!is_appcontainer_sid("S-1-5-18"));
    assert!(!is_appcontainer_sid("S-1-15-2-"));
    assert!(!is_appcontainer_sid("S-1-15-2-1-x"));
    assert!(!is_appcontainer_sid(&format!("{OURS_LIVE}\nS-1-15-2-9")));
}

#[test]
fn a_read_failure_aborts_the_add_without_a_write() {
    let outcome = merged_for_add(Err(anyhow::anyhow!("read failed")), vec![1u8]);
    assert!(outcome.is_err());
}

#[test]
fn an_add_keeps_every_existing_entry() {
    let outcome = merged_for_add(Ok(vec![vec![9u8], vec![8u8]]), vec![1u8]).expect("merged");
    assert_eq!(outcome, Some(vec![vec![9u8], vec![8u8], vec![1u8]]));
}

#[test]
fn an_add_of_a_present_sid_writes_nothing() {
    let outcome = merged_for_add(Ok(vec![vec![1u8]]), vec![1u8]).expect("merged");
    assert_eq!(outcome, None);
}

#[test]
fn reports_success_counts_and_failures_with_distinct_exit_codes() {
    assert_eq!(gc_report(&Ok(0)).exit_code, EXIT_OK);
    assert!(gc_report(&Ok(0)).line.contains("no orphaned"));
    assert!(gc_report(&Ok(1))
        .line
        .contains("removed 1 orphaned Ellmgate loopback exemption"));
    assert!(gc_report(&Ok(4))
        .line
        .contains("removed 4 orphaned Ellmgate loopback exemptions"));
    let failed = gc_report(&Err(anyhow::anyhow!("busy")));
    assert_eq!(failed.exit_code, EXIT_FAILED);
    assert!(failed.is_error);
    assert!(failed.line.contains("gc-loopback failed: busy"));
}
