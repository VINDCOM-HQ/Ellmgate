mod support;

use ellmgate_engine_config::{BUILT_IN_AGENTS, validate_managed_config};
use serde::Deserialize;
use serde_json::{Value, json};
use support::{read_json, valid_config};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParityFile {
    built_in_agents: Vec<String>,
    cases: Vec<ParityCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParityCase {
    name: String,
    disabled_native_agents: Vec<String>,
    accepted: bool,
}

fn parity() -> Result<ParityFile, serde_json::Error> {
    serde_json::from_value(read_json("fixtures/built-in-agents.parity.json"))
}

fn with_switched_off(names: &[String]) -> Value {
    let mut config = valid_config();
    config["disabledNativeAgents"] = json!(names);
    config
}

#[test]
fn the_contract_lists_the_eleven_engine_built_ins_and_the_hidden_system_agents() {
    let expected = parity().expect("parity file").built_in_agents;
    let listed: Vec<String> = BUILT_IN_AGENTS
        .iter()
        .map(|name| name.to_string())
        .collect();
    assert_eq!(listed, expected);
}

#[test]
fn every_shared_switch_off_case_is_accepted_or_refused_as_the_console_does() {
    let misses: Vec<String> = parity()
        .expect("parity file")
        .cases
        .iter()
        .filter_map(|case| {
            let result = validate_managed_config(&with_switched_off(&case.disabled_native_agents));
            (result.is_ok() != case.accepted).then(|| format!("{}: {result:?}", case.name))
        })
        .collect();
    assert!(misses.is_empty(), "{misses:#?}");
}
