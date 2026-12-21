use ellmgate_client::ListedTriggerResult;
use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::harness::HarnessTriggerRanEvent;
use ellmgate_engine_api::message::SessionMessage;

use super::Transcript;

fn timed(message: SessionMessage, millis: u64) -> SessionMessage {
    match message {
        SessionMessage::User(mut prompt) => {
            prompt.created_at = Timestamp::from_millis(millis);
            SessionMessage::User(prompt)
        }
        SessionMessage::Assistant(mut reply) => {
            reply.created_at = Timestamp::from_millis(millis);
            SessionMessage::Assistant(reply)
        }
    }
}

fn conversation() -> Transcript {
    Transcript::new(
        String::from("s"),
        vec![
            timed(crate::test_support::user("m1", "s", 1, "first"), 1_000),
            timed(crate::test_support::reply("m2", "s", 2).build(), 2_000),
            timed(crate::test_support::user("m3", "s", 3, "second"), 3_000),
        ],
    )
}

fn run(id: &str, session: &str, name: &str, outcome: &str) -> HarnessTriggerRanEvent {
    serde_json::from_value(serde_json::json!({
        "resultId": id, "sessionId": session, "rootSessionId": "s",
        "event": "before_finish", "action": "run_script", "name": name, "outcome": outcome
    }))
    .expect("trigger run")
}

fn stored(
    ran: HarnessTriggerRanEvent,
    created_at: Option<u64>,
    message_id: Option<&str>,
) -> ListedTriggerResult {
    ListedTriggerResult {
        ran,
        created_at: created_at.map(Timestamp::from_millis),
        message_id: message_id.map(str::to_string),
    }
}

fn texts(transcript: &Transcript, message_id: &str) -> Vec<String> {
    transcript
        .trigger_notes(message_id)
        .iter()
        .map(|note| note.text.clone())
        .collect()
}

fn shown(transcript: &Transcript) -> usize {
    ["m1", "m2", "m3"]
        .iter()
        .map(|id| transcript.trigger_notes(id).len())
        .sum()
}

#[test]
fn an_earlier_result_is_placed_under_the_message_it_ran_after() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(9_000),
        Some("m2"),
    )]);
    assert_eq!(
        texts(&transcript, "m2"),
        vec![String::from("✔ Check `lint` passed · before finishing")]
    );
    assert!(texts(&transcript, "m3").is_empty());
}

#[test]
fn without_a_loaded_message_a_result_goes_under_the_latest_message_before_it() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![
        stored(run("tr_1", "s", "lint", "passed"), Some(2_500), None),
        stored(
            run("tr_2", "s", "tests", "failed"),
            Some(3_500),
            Some("gone"),
        ),
        stored(run("tr_3", "s", "early", "passed"), Some(1_000), None),
    ]);
    assert_eq!(texts(&transcript, "m1").len(), 1);
    assert!(texts(&transcript, "m1")[0].contains("`early`"));
    assert_eq!(texts(&transcript, "m2").len(), 1);
    assert!(texts(&transcript, "m2")[0].contains("`lint`"));
    assert_eq!(texts(&transcript, "m3").len(), 1);
    assert!(texts(&transcript, "m3")[0].contains("`tests`"));
}

#[test]
fn a_result_older_than_every_loaded_message_is_not_shown() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![
        stored(run("tr_1", "s", "early", "passed"), Some(10), None),
        stored(run("tr_2", "s", "older", "passed"), Some(999), Some("gone")),
    ]);
    assert_eq!(shown(&transcript), 0);
}

#[test]
fn a_result_with_an_unreadable_time_counts_as_older_than_every_loaded_message() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![
        stored(run("tr_1", "s", "lint", "passed"), None, None),
        stored(run("tr_2", "s", "named", "passed"), None, Some("m2")),
    ]);
    assert_eq!(shown(&transcript), 1);
    assert!(texts(&transcript, "m2")[0].contains("`named`"));
}

#[test]
fn a_sub_agents_earlier_result_says_so() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "child", "lint", "passed"),
        Some(3_100),
        None,
    )]);
    assert!(texts(&transcript, "m3")[0].ends_with("· in a sub-agent"));
}

#[test]
fn a_list_before_its_live_copy_shows_the_result_once() {
    let mut transcript = conversation();
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(2_100),
        None,
    )]);
    assert!(transcript.add_trigger(&run("tr_1", "s", "lint", "passed")));
    assert_eq!(shown(&transcript), 1);
    assert_eq!(texts(&transcript, "m2").len(), 1);
}

#[test]
fn a_live_result_before_the_list_shows_once_where_the_list_places_it() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    assert_eq!(texts(&transcript, "m3").len(), 1);
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(1_500),
        Some("m1"),
    )]);
    assert_eq!(shown(&transcript), 1);
    assert_eq!(texts(&transcript, "m1").len(), 1);
}

#[test]
fn identical_runs_with_different_ids_all_show() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_2", "s", "lint", "passed"));
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(3_200),
        None,
    )]);
    transcript.add_trigger(&run("tr_3", "s", "lint", "passed"));
    assert_eq!(texts(&transcript, "m3").len(), 3);
}

#[test]
fn a_live_result_that_arrives_while_the_list_is_in_flight_shows_once() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    transcript.add_trigger(&run("tr_2", "s", "tests", "failed"));
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(3_100),
        None,
    )]);
    assert_eq!(shown(&transcript), 2);
    assert!(texts(&transcript, "m3")[1].contains("`tests`"));
}

#[test]
fn a_mid_step_list_missing_a_live_result_keeps_it() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_2", "s", "tests", "failed"));
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(2_100),
        None,
    )]);
    assert_eq!(texts(&transcript, "m2").len(), 1);
    assert_eq!(texts(&transcript, "m3").len(), 1);
    assert!(texts(&transcript, "m3")[0].contains("`tests`"));
}

#[test]
fn a_reload_with_the_same_ids_shows_each_result_once() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_2", "s", "tests", "failed"));
    let history = vec![
        stored(run("tr_1", "s", "lint", "passed"), Some(3_100), None),
        stored(run("tr_2", "s", "tests", "failed"), Some(3_200), None),
    ];
    transcript.load_trigger_history(history.clone());
    transcript.load_trigger_history(history);
    assert_eq!(texts(&transcript, "m3").len(), 2);
}

#[test]
fn the_same_live_result_twice_shows_once() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    assert_eq!(shown(&transcript), 1);
}

#[test]
fn a_live_result_the_list_cannot_place_stays_where_it_was_shown() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    transcript.load_trigger_history(vec![stored(run("tr_1", "s", "lint", "passed"), None, None)]);
    assert_eq!(texts(&transcript, "m3").len(), 1);
}

#[test]
fn live_results_carry_over_a_reload_of_the_same_session() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    let mut reloaded = conversation();
    reloaded.carry_live_triggers(&transcript);
    reloaded.load_trigger_history(Vec::new());
    assert_eq!(texts(&reloaded, "m3").len(), 1);
}

#[test]
fn live_results_do_not_carry_into_another_session() {
    let mut transcript = conversation();
    transcript.add_trigger(&run("tr_1", "s", "lint", "passed"));
    let mut other = Transcript::new(
        String::from("t"),
        vec![crate::test_support::user("m3", "t", 1, "hi")],
    );
    other.carry_live_triggers(&transcript);
    assert!(texts(&other, "m3").is_empty());
}

#[test]
fn an_empty_conversation_ignores_the_history() {
    let mut transcript = Transcript::new(String::from("s"), Vec::new());
    transcript.load_trigger_history(vec![stored(
        run("tr_1", "s", "lint", "passed"),
        Some(1),
        None,
    )]);
    assert!(!transcript.add_trigger(&run("tr_1", "s", "lint", "passed")));
}

fn recorded_list() -> Vec<ListedTriggerResult> {
    let exchange: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../sdk/contract/v1/exchanges/listTriggerResults.some.json"
    ))
    .expect("exchange");
    serde_json::from_value(exchange["response"]["body"]["data"].clone()).expect("list")
}

fn recorded_live() -> HarnessTriggerRanEvent {
    let exchange: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../sdk/contract/v1/exchanges/streamWorkspaceEvents.trigger-ran.json"
    ))
    .expect("exchange");
    serde_json::from_value(exchange["response"]["body"]["data"].clone()).expect("event")
}

const ROOT: &str = "sn_01jcz8k3m5n6p7q8r9s0t00001";
const ASKED: &str = "mg_01jcz8k3m5n6p7q8r9s0t00011";
const ANSWERED: &str = "mg_01jcz8k3m5n6p7q8r9s0t00012";

fn recorded_root() -> Transcript {
    Transcript::new(
        String::from(ROOT),
        vec![
            timed(
                crate::test_support::user(ASKED, ROOT, 1, "fix"),
                1_797_557_300_000,
            ),
            timed(
                crate::test_support::reply(ANSWERED, ROOT, 2).build(),
                1_797_557_450_000,
            ),
        ],
    )
}

#[test]
fn the_recorded_results_place_a_sub_agents_foreign_message_by_time_in_the_root() {
    let mut transcript = recorded_root();
    transcript.load_trigger_history(recorded_list());
    assert_eq!(
        texts(&transcript, ASKED),
        vec![String::from(
            "✖ Check `run-tests` failed (exit 1) · before finishing"
        )]
    );
    let answered = texts(&transcript, ANSWERED);
    assert_eq!(answered.len(), 3);
    assert!(answered[0].contains("`lint` passed") && answered[0].ends_with("· in a sub-agent"));
    assert!(answered[1].contains("Reviewer `code-review`"));
    assert!(
        answered[2].contains("`run-tests` failed") && answered[2].ends_with("· in a sub-agent")
    );
}

#[test]
fn the_recorded_live_event_and_list_share_one_result_in_either_order() {
    let mut transcript = recorded_root();
    assert!(transcript.add_trigger(&recorded_live()));
    transcript.load_trigger_history(recorded_list());
    assert_eq!(texts(&transcript, ASKED).len(), 1);
    assert_eq!(texts(&transcript, ANSWERED).len(), 3);
    let mut reversed = recorded_root();
    reversed.load_trigger_history(recorded_list());
    reversed.add_trigger(&recorded_live());
    assert_eq!(texts(&reversed, ASKED).len(), 1);
    assert_eq!(texts(&reversed, ANSWERED).len(), 3);
}
