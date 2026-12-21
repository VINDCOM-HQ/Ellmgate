use serde_json::json;

use super::{StepResults, held};
use crate::harness_triggers::history::Stored;

fn stored(name: &str) -> Stored {
    Stored {
        properties: json!({ "name": name }),
        created_ms: 5,
        after: Some(String::from("mg_after")),
    }
}

fn names(session_id: &str) -> Vec<(String, String)> {
    held(session_id)
        .into_iter()
        .map(|(id, found)| {
            (
                id,
                found.properties["name"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
            )
        })
        .collect()
}

#[test]
fn a_step_holds_its_results_until_it_ends() {
    let session = "sn_in_flight_holds";
    {
        let mut step = StepResults::new(session);
        step.hold("tr_one", stored("lint"));
        step.hold("tr_two", stored("test"));
        assert_eq!(
            names(session),
            [
                (String::from("tr_one"), String::from("lint")),
                (String::from("tr_two"), String::from("test")),
            ]
        );
    }
    assert!(held(session).is_empty());
}

#[test]
fn ending_one_step_keeps_another_steps_results() {
    let session = "sn_in_flight_two_steps";
    let mut first = StepResults::new(session);
    first.hold("tr_first", stored("lint"));
    {
        let mut second = StepResults::new(session);
        second.hold("tr_second", stored("test"));
    }
    assert_eq!(
        names(session),
        [(String::from("tr_first"), String::from("lint"))]
    );
    drop(first);
    assert!(held(session).is_empty());
}

#[test]
fn another_session_sees_none_of_them() {
    let mut step = StepResults::new("sn_in_flight_mine");
    step.hold("tr_mine", stored("lint"));
    assert!(held("sn_in_flight_other").is_empty());
}
