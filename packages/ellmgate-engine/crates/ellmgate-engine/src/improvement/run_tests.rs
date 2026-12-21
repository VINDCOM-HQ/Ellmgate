use super::*;
use crate::improvement::checks::CheckCounts;

fn attempt(status: ProbeStatus, unreadable: bool) -> Attempt {
    Attempt {
        index: 1,
        overlay: None,
        run: ProbeRun {
            session_id: String::from("ses_probe"),
            status,
            steps: 3,
            finish: String::from("stop"),
            summary: String::new(),
            checks: CheckCounts::default(),
        },
        changes: Vec::new(),
        unreadable,
        cost: 0.0,
        external: false,
    }
}

#[test]
fn an_attempt_whose_changes_could_not_be_read_is_never_usable() {
    assert!(attempt(ProbeStatus::Finished, false).usable());
    assert!(!attempt(ProbeStatus::Finished, true).usable());
    assert_eq!(
        candidate_code(&attempt(ProbeStatus::Finished, true)),
        SCRATCH_UNREADABLE
    );
    assert_eq!(
        candidate_code(&attempt(ProbeStatus::Finished, false)),
        "finished"
    );
}

#[test]
fn a_loop_with_an_unreadable_attempt_reports_it_instead_of_no_choice() {
    let unreadable = [
        attempt(ProbeStatus::Finished, true),
        attempt(ProbeStatus::Failed, false),
    ];
    assert_eq!(unchosen_outcome(&unreadable), SCRATCH_UNREADABLE);
    let failed = [attempt(ProbeStatus::Failed, false)];
    assert_eq!(unchosen_outcome(&failed), "none_chosen");
}
