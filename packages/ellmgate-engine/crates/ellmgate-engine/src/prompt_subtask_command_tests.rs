use serde_json::{Value, json};

use super::*;

fn command() -> SubtaskCommand {
    SubtaskCommand {
        name: String::from("audit"),
        arguments: String::from("payments"),
        agent: String::from("reviewer"),
        description: String::from("Audit a service"),
        prompt: String::from("Audit the payments service for unsafe SQL."),
    }
}

#[test]
fn the_user_message_names_the_command_and_is_visible() {
    let parts = subtask_user_parts(&command(), None);
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0]["type"], "text");
    assert_eq!(parts[0]["text"], "/audit payments\n");
    assert!(parts[0].get("ignored").is_none());
    assert_eq!(parts[1]["type"], "subtask");
    assert_eq!(parts[1]["agent"], "reviewer");
    assert_eq!(
        parts[1]["prompt"],
        "Audit the payments service for unsafe SQL."
    );
}

#[test]
fn the_client_supplied_invocation_part_id_is_kept() {
    let parts = subtask_user_parts(&command(), Some("prt_client"));
    assert_eq!(parts[0]["id"], "prt_client");
}

#[test]
fn the_task_call_carries_the_rendered_template_and_the_commands_agent() {
    let input = subtask_task_input(&command());
    assert_eq!(
        input,
        json!({
            "description": "Audit a service",
            "prompt": "Audit the payments service for unsafe SQL.",
            "subagent_type": "reviewer",
        })
    );
}

#[test]
fn a_command_without_a_description_is_described_by_its_name() {
    let mut command = command();
    command.description = String::new();
    assert_eq!(subtask_task_input(&command)["description"], "/audit");
}

#[test]
fn the_model_sees_the_command_and_the_subagents_result_rather_than_a_blank_turn() {
    let command = command();
    let user_parts = subtask_user_parts(&command, None);
    let tool_part = json!({
        "type": "tool",
        "tool": "task",
        "callId": "call_1",
        "state": {
            "status": "completed",
            "input": subtask_task_input(&command),
            "output": "<task_result>\nNo unsafe SQL found.\n</task_result>",
        },
    });
    let history: Vec<Value> = vec![
        json!({ "info": { "role": "user" }, "parts": user_parts }),
        json!({ "info": { "role": "assistant" }, "parts": [tool_part] }),
    ];
    let messages = crate::messages::to_gateway_messages(&history);
    assert_eq!(messages[0]["role"], "user");
    let user_text = messages[0]["content"].as_str().unwrap_or_default();
    assert!(user_text.starts_with("/audit payments\n"), "{user_text}");
    assert!(!user_text.trim().is_empty());
    assert_eq!(messages[1]["toolCalls"][0]["function"]["name"], "task");
    assert_eq!(messages[2]["role"], "tool");
    assert!(
        messages[2]["content"]
            .as_str()
            .unwrap_or_default()
            .contains("No unsafe SQL found.")
    );
}
