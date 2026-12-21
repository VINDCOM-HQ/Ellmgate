use super::*;

#[test]
fn a_marked_probe_is_labelled_and_narrowed_until_unmarked() {
    let limits = RunLimits {
        max_steps: Some(12),
        ..RunLimits::default()
    };
    mark_probe(
        "sn_registry_probe",
        ProbeMark {
            loop_id: String::from("lp_registry"),
            index: 2,
            limits,
        },
    );
    assert_eq!(
        label("sn_registry_probe"),
        Some(json!({ "loopId": "lp_registry", "index": 2 }))
    );
    assert_eq!(self::limits("sn_registry_probe"), limits);
    unmark_probe("sn_registry_probe");
    assert_eq!(label("sn_registry_probe"), None);
    assert_eq!(self::limits("sn_registry_probe"), RunLimits::default());
}

#[test]
fn a_request_is_taken_once_for_its_message() {
    request("sn_registry_request", "mg_1");
    assert!(!take_request("sn_registry_request", "mg_2"));
    assert!(take_request("sn_registry_request", "mg_1"));
    assert!(!take_request("sn_registry_request", "mg_1"));
    request("sn_registry_request", "mg_3");
    withdraw("sn_registry_request", "mg_3");
    assert!(!take_request("sn_registry_request", "mg_3"));
}

#[test]
fn one_loop_runs_per_root_at_a_time() {
    let first = begin_loop("sn_registry_loop");
    assert!(first.is_some());
    assert!(begin_loop("sn_registry_loop").is_none());
    assert!(loop_running("sn_registry_loop"));
    drop(first);
    assert!(!loop_running("sn_registry_loop"));
}

#[test]
fn a_probe_guard_unmarks_its_probe_when_dropped() {
    let mark = ProbeMark {
        loop_id: String::from("lp_guard"),
        index: 1,
        limits: RunLimits::default(),
    };
    let guard = guarded("sn_registry_guard", mark);
    assert!(probe("sn_registry_guard").is_some());
    drop(guard);
    assert!(probe("sn_registry_guard").is_none());
}

#[test]
fn a_request_older_than_its_lifetime_is_never_taken() {
    request_at("sn_registry_stale", "mg_old", 1_000);
    assert!(!take_request_at(
        "sn_registry_stale",
        "mg_old",
        1_000 + REQUEST_LIFETIME_MS + 1
    ));
    request_at("sn_registry_stale", "mg_new", 5_000);
    assert!(take_request_at("sn_registry_stale", "mg_new", 5_001));
}
