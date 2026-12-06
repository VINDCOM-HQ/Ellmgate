use std::time::Duration;

use super::*;

const PROGRAM: &str = "/dev/build/ellmgate-engine";

#[test]
fn a_development_build_waits_long_enough_for_a_cold_debug_engine() {
    assert!(deadline(true) >= Duration::from_secs(90));
    assert_eq!(deadline(false), Duration::from_secs(20));
}

#[test]
fn the_stage_names_how_far_the_engine_got() {
    assert_eq!(stage("", false), Stage::Silent);
    assert_eq!(stage("  \n", false), Stage::Silent);
    assert_eq!(stage("opening storage\n", false), Stage::Started);
    assert_eq!(stage("", true), Stage::Listening);
}

#[test]
fn progress_is_reported_after_a_few_seconds_and_then_every_ten() {
    let limit = Duration::from_secs(120);
    let mut progress = Progress::default();
    assert_eq!(progress.due(Duration::from_secs(1), limit), None);
    let first = progress.due(Duration::from_secs(5), limit);
    assert_eq!(
        first.as_deref(),
        Some("Still waiting for the Ellmgate engine to start (5 s of up to 120 s)...")
    );
    assert_eq!(progress.due(Duration::from_secs(9), limit), None);
    assert!(progress.due(Duration::from_secs(15), limit).is_some());
}

#[test]
fn engine_output_is_shown_without_colour_codes_and_capped() {
    let coloured = "\u{1b}[2m2026-12-06T09:15:58Z\u{1b}[0m \u{1b}[33m WARN\u{1b}[0m refused\n";
    assert_eq!(
        last_lines(coloured),
        vec!["2026-12-06T09:15:58Z  WARN refused"]
    );
    let many: String = (0..40).map(|index| format!("line {index}\n")).collect();
    let shown = last_lines(&many);
    assert_eq!(shown.len(), 12);
    assert_eq!(shown.last().map(String::as_str), Some("line 39"));
}

#[test]
fn an_engine_that_stops_reports_its_status_and_its_own_last_lines() {
    let text = exited(
        "exit code: 1",
        "Error: could not open protected local storage\n",
    );
    assert!(
        text.contains("stopped while starting (exit code: 1)"),
        "{text}"
    );
    assert!(
        text.contains("  Error: could not open protected local storage"),
        "{text}"
    );
    assert!(!text.contains("see the log"), "{text}");
}

#[test]
fn a_silent_timeout_says_nothing_was_printed_and_how_to_check() {
    let text = timed_out(Stage::Silent, Duration::from_secs(120), "", true, PROGRAM);
    assert!(text.contains("did not start within 120 s"), "{text}");
    assert!(text.contains("The engine printed nothing."), "{text}");
    assert!(
        text.contains("/dev/build/ellmgate-engine --version"),
        "{text}"
    );
}

#[test]
fn a_timeout_after_listening_names_the_health_check() {
    let text = timed_out(
        Stage::Listening,
        Duration::from_secs(20),
        "ellmgate engine listening on http://127.0.0.1:5\n",
        false,
        PROGRAM,
    );
    assert!(
        text.contains("did not answer its health check within 20 s"),
        "{text}"
    );
    assert!(text.contains("listening on http://127.0.0.1:5"), "{text}");
    assert!(text.contains("Restart Ellmgate"), "{text}");
}

#[test]
fn release_timeouts_never_give_development_advice() {
    for stage in [Stage::Silent, Stage::Started, Stage::Listening] {
        let text = timed_out(stage, Duration::from_secs(20), "x\n", false, PROGRAM);
        for development_only in ["bun ", "serve:agent", "debug", PROGRAM] {
            assert!(!text.contains(development_only), "{stage:?}: {text}");
        }
    }
}
