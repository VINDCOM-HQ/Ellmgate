use serde_json::{Value, json};

use super::*;

fn lock() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn with_managed<T>(name: &str, config: &Value, run: impl FnOnce(&str) -> T) -> T {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(scratch.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(scratch.path());
    let directory = scratch.path().join("workspace");
    std::fs::create_dir_all(&directory).unwrap_or_else(|error| panic!("{error}"));
    run(&directory.to_string_lossy())
}

fn persona(mode: &str) -> Value {
    json!({ "managed": true, "mode": mode, "prompt": "You help.", "description": "Helps with research" })
}

fn delivered_config() -> Value {
    json!({
        "agent": {
            "researcher": persona("subagent"),
            "hr-helper": persona("subagent"),
            "general": { "managed": true, "permission": {} }
        }
    })
}

fn decide_for(directory: &str, agent: &str, target: &str) -> String {
    let rules = crate::agent::agent_permission(directory, agent);
    crate::permission::decide(crate::permission::TargetKind::Text, "task", target, &rules)
}

fn empty_inventory() -> crate::mcp_client::Inventory {
    crate::mcp_client::Inventory::empty(std::sync::Arc::new(crate::clock::SystemClock))
}

fn task_description(defs: &[Value]) -> String {
    defs.iter()
        .find(|definition| definition["function"]["name"] == "task")
        .and_then(|definition| definition["function"]["description"].as_str())
        .unwrap_or_default()
        .to_string()
}

#[test]
fn the_reserved_target_expands_to_the_delivered_custom_personas() {
    let targets = [
        String::from("explore"),
        String::from(CUSTOM_PERSONAS_TARGET),
    ];
    let delivered = [String::from("researcher")];
    assert_eq!(
        expanded(&targets, &delivered),
        vec![String::from("explore"), String::from("researcher")]
    );
    assert_eq!(expanded(&targets, &[]), vec![String::from("explore")]);
}

#[test]
fn only_managed_entries_that_are_not_built_ins_count_as_delivered() {
    let agents = json!({
        "researcher": { "managed": true },
        "local-helper": { "managed": false },
        "general": { "managed": true },
        "title": { "managed": true }
    });
    assert_eq!(
        delivered_in(Some(&agents)),
        vec![String::from("researcher")]
    );
    assert!(delivered_in(None).is_empty());
}

#[test]
fn build_may_start_any_delivered_custom_persona() {
    let _guard = lock();
    with_managed("targets-build-personas", &delivered_config(), |directory| {
        for target in ["researcher", "hr-helper", "explore", "security-review"] {
            assert_ne!(decide_for(directory, "build", target), "deny", "{target}");
        }
        assert_eq!(decide_for(directory, "build", "undelivered"), "deny");
        assert_eq!(decide_for(directory, "plan", "researcher"), "deny");
    });
}

#[test]
fn policy_still_decides_a_start_of_a_delivered_persona() {
    let _guard = lock();
    let mut config = delivered_config();
    config["permission"] = json!({ "task": { "researcher": "deny" } });
    with_managed("targets-build-policy", &config, |directory| {
        assert_eq!(decide_for(directory, "build", "researcher"), "deny");
        assert_ne!(decide_for(directory, "build", "hr-helper"), "deny");
    });
}

#[test]
fn builds_task_tool_lists_the_delivered_personas_in_a_real_turn() {
    let _guard = lock();
    with_managed("targets-build-turn", &delivered_config(), |directory| {
        let tools = crate::turn_tools::turn_tools(directory, "build", &empty_inventory(), None);
        let text = task_description(&tools.tool_defs);
        assert!(text.contains("- researcher:"), "{text}");
        assert!(text.contains("- explore:"), "{text}");
    });
}

#[test]
fn a_specialists_task_tool_lists_only_its_targets_in_a_real_turn() {
    let _guard = lock();
    with_managed(
        "targets-specialist-turn",
        &delivered_config(),
        |directory| {
            let tools = crate::turn_tools::turn_tools(
                directory,
                "security-review",
                &empty_inventory(),
                None,
            );
            let text = task_description(&tools.tool_defs);
            assert!(text.contains("- explore:"), "{text}");
            assert!(!text.contains("- general:"), "{text}");
            assert!(!text.contains("- researcher:"), "{text}");
        },
    );
}

#[test]
fn a_persona_offered_only_in_another_app_is_not_a_delivered_target_here() {
    let agents = json!({
        "researcher": { "managed": true, "apps": ["vscode"] },
        "hr-helper": { "managed": true, "apps": ["desktop", "tui"] },
        "anywhere": { "managed": true }
    });
    let mut desktop = delivered_for(
        Some(&agents),
        Some(ellmgate_engine_config::ClientApp::Desktop),
    );
    desktop.sort();
    assert_eq!(
        desktop,
        vec![String::from("anywhere"), String::from("hr-helper")]
    );
    let mut vscode = delivered_for(
        Some(&agents),
        Some(ellmgate_engine_config::ClientApp::Vscode),
    );
    vscode.sort();
    assert_eq!(
        vscode,
        vec![String::from("anywhere"), String::from("researcher")]
    );
}
