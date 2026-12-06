#![allow(clippy::expect_used, clippy::panic)]

use ellmgate_engine_config::ModelRef;
use ellmgate_engine_config::agents::RoutingRule;
use ellmgate_engine_config::routing::{RoutingInput, RunMode, Signals, route, signals};

const FIXTURES_JSON: &str = include_str!("../fixtures/persona-routing.parity.json");
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureInput {
    text: String,
    agent_mode: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureSignals {
    message_length: usize,
    file_count: usize,
    complexity_score: usize,
}

#[derive(serde::Deserialize)]
struct FixtureCase {
    description: String,
    rules: Vec<RoutingRule>,
    input: FixtureInput,
    expected: Option<ModelRef>,
    signals: Option<FixtureSignals>,
}

#[derive(serde::Deserialize)]
struct FixtureFile {
    cases: Vec<FixtureCase>,
}

fn fixtures() -> FixtureFile {
    serde_json::from_str(FIXTURES_JSON).expect("persona-routing.parity.json must parse")
}

fn mode_of(name: &str) -> RunMode {
    match name {
        "subagent" => RunMode::Subagent,
        "primary" => RunMode::Primary,
        other => panic!("unknown agent mode {other}"),
    }
}

#[test]
fn every_fixture_case_selects_the_same_model_as_the_console() {
    let fixtures = fixtures();
    assert!(
        !fixtures.cases.is_empty(),
        "the fixture file must not be empty"
    );
    for case in &fixtures.cases {
        let input = RoutingInput {
            text: &case.input.text,
            mode: mode_of(&case.input.agent_mode),
        };
        assert_eq!(
            route(&case.rules, &input),
            case.expected.as_ref(),
            "fixture case {:?} diverged",
            case.description
        );
    }
}

#[test]
fn every_fixture_case_measures_the_same_signals_as_the_console() {
    let fixtures = fixtures();
    let measured: Vec<&FixtureCase> = fixtures
        .cases
        .iter()
        .filter(|case| case.signals.is_some())
        .collect();
    assert!(
        !measured.is_empty(),
        "the fixture file must pin some signals"
    );
    for case in measured {
        let Some(expected) = &case.signals else {
            continue;
        };
        assert_eq!(
            signals(&case.input.text),
            Signals {
                message_length: expected.message_length,
                file_count: expected.file_count,
                complexity_score: expected.complexity_score,
            },
            "fixture case {:?} measured differently",
            case.description
        );
    }
}
