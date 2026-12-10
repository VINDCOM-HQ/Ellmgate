use serde_json::Value;

use super::Dialect;
use super::classes::ExecClass;
use super::controls_contract::{CONTRACT_TEXT, allow_list, contract};
use super::test_support::{Fixture, allow_list_json, analysed, fixtures};

fn raw_contract() -> Value {
    serde_json::from_str(CONTRACT_TEXT).expect("the capability contract is JSON")
}

fn check_examples(dialect: Dialect, shell: &str, program: &Fixture) {
    assert!(
        !program.allowed.is_empty() && !program.denied.is_empty(),
        "{shell} {} needs an allowed and a refused example",
        program.name
    );
    for example in &program.allowed {
        let analysis = analysed(dialect, example);
        assert!(
            analysis.read_only_admitted(),
            "{shell}: {example} should be admitted, refused for {:?} {:?} {:?}",
            analysis.read_only_refusals,
            analysis.capabilities,
            analysis.classes
        );
    }
    for example in &program.denied {
        assert!(
            !analysed(dialect, example).read_only_admitted(),
            "{shell}: {example} should be refused"
        );
    }
}

#[test]
fn the_engine_reads_both_contract_files() {
    assert!(contract().is_some());
    assert!(allow_list().is_some());
    let read_only = super::controls_contract::definition("read_only").expect("read_only");
    assert_eq!(
        allow_list_json()["version"].as_u64(),
        Some(u64::from(read_only.version))
    );
}

#[test]
fn every_allow_list_entry_has_a_positive_and_a_negative_fixture_that_hold() {
    for program in fixtures("/shell/posix") {
        check_examples(Dialect::Posix, "posix", &program);
    }
    for program in fixtures("/shell/powershell/cmdlets") {
        check_examples(Dialect::PowerShell, "powershell", &program);
    }
    for program in fixtures("/shell/cmd") {
        check_examples(Dialect::Cmd, "cmd", &program);
    }
    for program in fixtures("/shell/git/subcommands") {
        for dialect in [Dialect::Posix, Dialect::PowerShell, Dialect::Cmd] {
            check_examples(dialect, "git", &program);
        }
    }
}

#[test]
fn execution_classes_match_the_contract_both_ways() {
    let offered: Vec<String> = raw_contract()["executionClasses"]
        .as_array()
        .expect("execution classes")
        .iter()
        .map(|entry| entry["id"].as_str().expect("id").to_string())
        .collect();
    let engine: Vec<String> = ExecClass::ALL
        .iter()
        .map(|class| class.name().to_string())
        .collect();
    assert_eq!(offered, engine);
}

#[test]
fn every_control_names_only_what_the_engine_enforces() {
    let contract = contract().expect("contract");
    let kinds = [
        "tool_off",
        "allow_list",
        "capability_deny",
        "capability_ask",
        "path_deny",
        "bundle",
    ];
    for control in &contract.controls {
        assert!(kinds.contains(&control.kind.as_str()), "{}", control.id);
        assert!(
            matches!(control.action.as_str(), "deny" | "ask"),
            "{}",
            control.id
        );
        for capability in &control.capabilities {
            assert!(
                super::Capability::from_name(capability).is_some(),
                "{capability}"
            );
        }
        for class in &control.classes {
            assert!(ExecClass::from_name(class).is_some(), "{class}");
        }
        for included in &control.includes {
            assert!(
                super::controls_contract::definition(included).is_some(),
                "{included}"
            );
        }
    }
    for class in &contract.closure.denied {
        assert!(ExecClass::from_name(class).is_some(), "{class}");
    }
}

#[test]
fn the_read_only_tool_list_names_tools_the_engine_has() {
    let list = allow_list_json();
    let engine: Vec<String> = crate::tools::definitions()
        .iter()
        .chain(crate::mode_switch::definitions().iter())
        .filter_map(|definition| {
            definition
                .pointer("/function/name")
                .or_else(|| definition.get("name"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .chain(
            [
                "question",
                "task",
                "teammate",
                "recall",
                "invalid",
                "session_search",
                "skill",
                "list",
            ]
            .into_iter()
            .map(str::to_string),
        )
        .collect();
    let named = [
        "/tools/allowed",
        "/tools/allowedUnlessNoNetwork",
        "/tools/denied",
    ]
    .iter()
    .flat_map(|pointer| {
        list.pointer(pointer)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    })
    .filter_map(|tool| tool.as_str().map(str::to_string))
    .collect::<Vec<_>>();
    for tool in &named {
        assert!(engine.contains(tool), "{tool} is not an engine tool");
    }
}
