use ellmgate_engine_api::improvement::ImprovementProgressEvent;

use super::improvement::{heading, probes_line};

pub(crate) fn progress() -> ImprovementProgressEvent {
    let frame: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../sdk/contract/v1/fixtures/EventFrame.improvement.progress.json"
    ))
    .expect("frame");
    serde_json::from_value(frame["data"].clone()).expect("progress")
}

#[test]
fn the_heading_shows_the_phase_and_spend_against_the_ceiling() {
    assert_eq!(
        heading(&progress()),
        "improving · trying attempts · $0.1700 of $2.00"
    );
}

#[test]
fn every_attempt_shows_its_status_and_cost() {
    assert_eq!(
        probes_line(&progress()),
        "base attempt ✔ finished $0.1200 · attempt 1 ▸ running $0.0400"
    );
}
