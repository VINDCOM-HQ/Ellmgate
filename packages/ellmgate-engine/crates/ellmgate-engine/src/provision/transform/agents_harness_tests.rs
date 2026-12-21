use serde_json::{Map, Value, json};

use super::*;
use crate::provision::test_support::{MANAGED_CONFIG_FIXTURE, typed};

fn fixture() -> ManagedConfigV2 {
    let value: Value =
        serde_json::from_str(MANAGED_CONFIG_FIXTURE).unwrap_or_else(|error| panic!("{error}"));
    typed(&value)
}

fn transformed(config: &ManagedConfigV2, policy: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    transform_agents(config, policy, &mut out);
    out
}

fn persona(harness: Value, permissions: Value) -> ManagedConfigV2 {
    typed(&json!({
        "personas": [{
            "name": "scoped",
            "role": "primary",
            "prompt": "Work.",
            "modelStrategy": "inherit",
            "routingRules": [],
            "permissions": permissions,
            "harness": harness,
            "apps": ["desktop"]
        }]
    }))
}

#[test]
fn a_persona_harness_and_its_apps_reach_the_runtime_entry() {
    let config = fixture();
    let out = transformed(&config, &Map::new());
    let reviewer = &out["agent"]["reviewer"];
    assert_eq!(reviewer["harness"]["version"], 3);
    assert_eq!(reviewer["harness"]["toolSet"][0], "read");
    assert_eq!(reviewer["apps"], json!(["desktop", "tui"]));
    assert!(out["agent"]["researcher"].get("harness").is_none());
    assert!(out["agent"]["researcher"].get("apps").is_none());
}

#[test]
fn delegation_targets_and_skills_become_narrowing_rules() {
    let config = fixture();
    let out = transformed(&config, &Map::new());
    let permission = &out["agent"]["reviewer"]["permission"];
    assert_eq!(
        permission["task"],
        json!({ "*": "deny", "researcher": "allow" })
    );
    assert_eq!(
        permission["skill"],
        json!({ "*": "deny", "security-review": "allow" })
    );
}

#[test]
fn the_policy_floor_still_wins_over_a_harness_target() {
    let config = persona(
        json!({ "version": 1, "delegation": { "targets": ["explore", "general"] } }),
        json!([{ "permission": "task", "pattern": "*", "action": "allow" }]),
    );
    let policy: Map<String, Value> = serde_json::from_value(json!({
        "task": { "general": "deny" }
    }))
    .unwrap_or_else(|error| panic!("{error}"));
    let out = transformed(&config, &policy);
    assert_eq!(
        out["agent"]["scoped"]["permission"]["task"],
        json!({ "general": "deny", "*": "deny", "explore": "allow" })
    );
}

#[test]
fn a_persona_allow_cannot_widen_the_harness_narrowing() {
    let config = persona(
        json!({ "version": 1, "skills": ["docs"] }),
        json!([
            { "permission": "skill", "pattern": "*", "action": "allow" },
            { "permission": "skill", "pattern": "deploy", "action": "allow" }
        ]),
    );
    let out = transformed(&config, &Map::new());
    assert_eq!(
        out["agent"]["scoped"]["permission"]["skill"],
        json!({ "*": "deny", "docs": "allow" })
    );
}

#[test]
fn built_in_availability_and_the_sub_agent_policy_reach_the_runtime_config() {
    let out = transformed(&fixture(), &Map::new());
    assert_eq!(
        out["agentAvailability"],
        json!({ "build": ["desktop", "tui", "vscode"], "explore": ["desktop"] })
    );
    assert_eq!(out["subagentPolicy"]["maxRunning"], 4);
    assert_eq!(out["subagentPolicy"]["resourceBufferPercent"], 25);
    let bare = transformed(&typed(&json!({})), &Map::new());
    assert!(bare.get("agentAvailability").is_none());
    assert!(bare.get("subagentPolicy").is_none());
}
