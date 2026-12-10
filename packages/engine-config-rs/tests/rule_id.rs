mod support;

use std::collections::BTreeSet;

use ellmgate_engine_config::{
    IssueCode, PolicyRule, RULE_ID_MAX_LEN, RuleId, validate_managed_config,
};
use serde_json::{Value, json};

use support::valid_config;

fn with_tool_permissions(rules: Value) -> Value {
    let mut config = valid_config();
    config["toolPermissions"] = rules;
    config
}

#[test]
fn accepts_opaque_ids_and_refuses_ones_a_key_could_not_carry() {
    let longest = "r".repeat(RULE_ID_MAX_LEN);
    for text in [
        "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01",
        "a",
        "policy:1.rule_2-x",
        longest.as_str(),
    ] {
        assert_eq!(
            RuleId::parse(text).map(String::from).as_deref(),
            Ok(text),
            "{text}"
        );
    }
    let too_long = "r".repeat(RULE_ID_MAX_LEN + 1);
    for text in [
        "",
        " a",
        "a b",
        "-a",
        ".a",
        "a/b",
        "a\u{0}b",
        "ü",
        too_long.as_str(),
    ] {
        assert!(RuleId::parse(text).is_err(), "{text:?} was accepted");
    }
}

#[test]
fn every_rule_of_the_shared_fixture_carries_a_distinct_rule_id() {
    let config = validate_managed_config(&valid_config()).expect("fixture is valid");
    let ids: Vec<&str> = config
        .tool_permissions
        .iter()
        .filter_map(|rule| rule.rule_id.as_ref().map(RuleId::as_str))
        .collect();
    assert_eq!(ids.len(), config.tool_permissions.len());
    assert_eq!(ids.iter().collect::<BTreeSet<_>>().len(), ids.len());
    assert!(
        config
            .personas
            .iter()
            .flat_map(|persona| persona.permissions.iter())
            .all(|rule| rule.rule_id.is_none())
    );
}

#[test]
fn a_rule_from_a_console_without_rule_ids_still_reads() {
    let config = with_tool_permissions(json!([
        { "permission": "bash", "pattern": "*", "action": "ask" }
    ]));
    let parsed = validate_managed_config(&config).expect("a rule without an id is read");
    assert_eq!(parsed.tool_permissions[0].rule_id, None);
}

#[test]
fn the_rule_id_round_trips_under_its_wire_name() {
    let rule: PolicyRule = serde_json::from_value(json!({
        "ruleId": "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01",
        "permission": "bash",
        "pattern": "git *",
        "action": "ask"
    }))
    .expect("rule reads");
    assert_eq!(
        rule.rule_id.as_ref().map(RuleId::as_str),
        Some("019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01")
    );
    let written = serde_json::to_value(&rule).expect("rule writes");
    assert_eq!(
        written["ruleId"],
        json!("019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01")
    );
    let without: PolicyRule = serde_json::from_value(json!({
        "permission": "bash",
        "pattern": "*",
        "action": "ask"
    }))
    .expect("rule reads");
    let written = serde_json::to_value(&without).expect("rule writes");
    assert!(written.get("ruleId").is_none());
}

#[test]
fn a_malformed_rule_id_refuses_the_config() {
    for bad in [json!("rule one"), json!(7), json!("")] {
        let config = with_tool_permissions(json!([
            { "ruleId": bad, "permission": "bash", "pattern": "*", "action": "ask" }
        ]));
        let issues = validate_managed_config(&config).expect_err("malformed id refused");
        assert_eq!(issues[0].code, IssueCode::InvalidShape, "{bad}");
    }
}

#[test]
fn the_same_rule_id_twice_refuses_the_config() {
    let config = with_tool_permissions(json!([
        { "ruleId": "same", "permission": "bash", "pattern": "*", "action": "ask" },
        { "ruleId": "other", "permission": "read", "pattern": "*", "action": "allow" },
        { "ruleId": "same", "permission": "bash", "pattern": "rm *", "action": "deny" }
    ]));
    let issues = validate_managed_config(&config).expect_err("repeated id refused");
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].code, IssueCode::DuplicateName);
    assert_eq!(issues[0].path, "/toolPermissions/2/ruleId");
}
