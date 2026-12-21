use serde_json::Value;

use super::*;

fn description(definitions: &[Value], tool: &str) -> String {
    definitions
        .iter()
        .find(|definition| definition["function"]["name"] == tool)
        .and_then(|definition| definition["function"]["description"].as_str())
        .unwrap_or_default()
        .to_string()
}

fn scratch() -> (ellmgate_safe_remove::ScratchDir, String) {
    let scratch = ellmgate_safe_remove::ScratchDir::new("task-targets")
        .unwrap_or_else(|error| panic!("{error}"));
    let directory = scratch.path().to_string_lossy().into_owned();
    (scratch, directory)
}

#[test]
fn delegation_targets_narrow_the_listed_sub_agents() {
    let (_scratch, directory) = scratch();
    let targets = [String::from("explore")];
    let narrowed = definitions_for(&directory, Some(&targets));
    for tool in ["task", "teammate"] {
        let text = description(&narrowed, tool);
        assert!(text.contains("- explore:"), "{tool}: {text}");
        assert!(!text.contains("- general:"), "{tool}: {text}");
    }
    let everyone = definitions_for(&directory, None);
    assert!(description(&everyone, "task").contains("- general:"));
    assert!(description(&everyone, "task").contains("- explore:"));
}

#[test]
fn without_targets_the_tool_list_is_unchanged() {
    let (_scratch, directory) = scratch();
    let before = definitions(&directory);
    let after = with_targets(&directory, "build", before.clone());
    assert_eq!(after, before);
}

#[test]
fn narrowing_leaves_other_tools_alone() {
    let (_scratch, directory) = scratch();
    let other = serde_json::json!({ "type": "function", "function": { "name": "read", "description": "Reads" } });
    let targets = [String::from("explore")];
    assert_eq!(narrowed(&directory, other.clone(), &targets), other);
    let task = definitions(&directory)
        .into_iter()
        .find(|definition| definition["function"]["name"] == "task")
        .unwrap_or_default();
    let narrowed_task = narrowed(&directory, task, &targets);
    assert!(!description(&[narrowed_task], "task").contains("- general:"));
}
