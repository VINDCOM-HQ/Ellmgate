use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use super::web_egress::blocked_egress;
use super::web_policy::is_blocked;
use crate::shell_parser::{Shell, normalise_command};

const POLICY_DECISIONS_JSON: &str = include_str!(
    "../../../../../platform-core/src/web-search/parity-fixtures/policy-decisions.json"
);
const SHELL_EGRESS_JSON: &str =
    include_str!("../../../../../platform-core/src/web-search/parity-fixtures/shell-egress.json");

#[derive(Deserialize)]
struct PolicyDecisionCase {
    description: String,
    policy: String,
    url: String,
    blocked: bool,
}

#[derive(Deserialize)]
struct PolicyDecisionFile {
    policies: HashMap<String, Value>,
    cases: Vec<PolicyDecisionCase>,
}

#[derive(Deserialize)]
struct EgressCase {
    description: String,
    command: String,
    policy: Option<String>,
    #[serde(rename = "blockedHost")]
    blocked_host: Option<String>,
}

#[derive(Deserialize)]
struct EgressFile {
    policies: HashMap<String, Value>,
    cases: Vec<EgressCase>,
}

fn load<T: serde::de::DeserializeOwned>(name: &str, json: &str) -> T {
    serde_json::from_str(json).unwrap_or_else(|error| panic!("{name} must parse: {error}"))
}

#[test]
fn policy_decisions_match_the_shared_fixtures() {
    let file: PolicyDecisionFile = load("policy-decisions.json", POLICY_DECISIONS_JSON);
    assert!(!file.cases.is_empty());
    for case in &file.cases {
        let policy = file
            .policies
            .get(&case.policy)
            .unwrap_or_else(|| panic!("{}: unknown policy {}", case.description, case.policy));
        assert_eq!(
            is_blocked(&case.url, Some(policy)),
            case.blocked,
            "{}: {}",
            case.description,
            case.url
        );
    }
}

#[test]
fn shell_egress_decisions_match_the_shared_fixtures() {
    let file: EgressFile = load("shell-egress.json", SHELL_EGRESS_JSON);
    assert!(!file.cases.is_empty());
    for case in &file.cases {
        let policy = case.policy.as_ref().map(|name| {
            file.policies
                .get(name)
                .unwrap_or_else(|| panic!("{}: unknown policy {name}", case.description))
        });
        let normalised = normalise_command(&case.command, Shell::Bash);
        assert_eq!(
            blocked_egress(&case.command, &normalised, policy),
            case.blocked_host,
            "{}: {}",
            case.description,
            case.command
        );
    }
}
