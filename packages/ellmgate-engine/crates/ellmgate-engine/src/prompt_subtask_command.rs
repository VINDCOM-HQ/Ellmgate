use serde_json::{Value, json};

use super::{
    AssistantSeed, CommandFailure, ToolInvocation, command_invocation, create_assistant_message,
    create_user_message, drive_session, finish_tool_part,
};
use crate::AppState;
use crate::clock;
use crate::id_mint;
use crate::session;

pub(super) struct SubtaskCommand {
    pub name: String,
    pub arguments: String,
    pub agent: String,
    pub description: String,
    pub prompt: String,
}

pub(super) struct SubtaskTurn<'a> {
    pub directory: &'a str,
    pub worktree: &'a str,
    pub cwd: &'a str,
    pub session_id: &'a str,
    pub user_agent: &'a str,
    pub user_model: Value,
    pub input: &'a Value,
}

pub(super) fn subtask_user_parts(
    command: &SubtaskCommand,
    invocation_part_id: Option<&str>,
) -> Vec<Value> {
    let mut invocation = json!({
        "type": "text",
        "text": format!("{}\n", command_invocation(&command.name, &command.arguments)),
    });
    if let Some(part_id) = invocation_part_id
        && let Value::Object(map) = &mut invocation
    {
        map.insert(String::from("id"), Value::String(part_id.to_string()));
    }
    vec![
        invocation,
        json!({
            "type": "subtask",
            "agent": command.agent,
            "description": command.description,
            "command": command.name,
            "prompt": command.prompt,
        }),
    ]
}

pub(super) fn subtask_task_input(command: &SubtaskCommand) -> Value {
    let description = if command.description.trim().is_empty() {
        command_invocation(&command.name, "")
    } else {
        command.description.clone()
    };
    json!({
        "description": description,
        "prompt": command.prompt,
        "subagent_type": command.agent,
    })
}

fn user_message_input(command: &SubtaskCommand, turn: &SubtaskTurn<'_>) -> Value {
    let invocation_part_id = turn.input.get("invocationPartID").and_then(Value::as_str);
    let mut message_input = json!({
        "agent": turn.user_agent,
        "model": turn.user_model,
        "parts": subtask_user_parts(command, invocation_part_id),
    });
    if let Value::Object(map) = &mut message_input {
        if let Some(message_id) = turn.input.get("messageId").and_then(Value::as_str) {
            map.insert(
                String::from("messageId"),
                Value::String(message_id.to_string()),
            );
        }
        if let Some(variant) = turn.input.get("variant").filter(|value| !value.is_null()) {
            map.insert(String::from("variant"), variant.clone());
        }
    }
    message_input
}

pub(super) async fn run_subtask_command(
    state: &AppState,
    command: &SubtaskCommand,
    turn: &SubtaskTurn<'_>,
) -> Result<Value, CommandFailure> {
    let SubtaskTurn {
        directory,
        worktree,
        cwd,
        session_id,
        user_agent,
        ..
    } = *turn;
    session::cleanup_revert(state, directory, session_id);
    let user = create_user_message(
        state,
        directory,
        session_id,
        &user_message_input(command, turn),
    );
    session::touch(state, directory, session_id);
    let user_id = user
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let mut assistant = create_assistant_message(
        state,
        directory,
        &AssistantSeed {
            session_id,
            worktree,
            cwd,
            parent_id: &user_id,
            agent: user_agent,
            model: &turn.user_model,
        },
    );
    let assistant_id = assistant
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let invocation = ToolInvocation {
        part_id: id_mint::mint_string(crate::id_mint::EidKind::Block),
        call_id: id_mint::mint_string(crate::id_mint::EidKind::ToolCall),
        name: String::from("task"),
        input: subtask_task_input(command),
        rejection: None,
    };
    session::update_part(
        state,
        directory,
        &json!({
            "id": invocation.part_id,
            "messageId": assistant_id,
            "sessionId": session_id,
            "type": "tool",
            "tool": invocation.name,
            "callId": invocation.call_id,
            "state": {
                "status": "running",
                "input": invocation.input,
                "time": { "start": clock::now_ms() },
            },
        }),
        None,
    );

    let result = Box::pin(crate::tools::task_teammate::execute_task(
        state,
        directory,
        session_id,
        worktree,
        cwd,
        &assistant_id,
        &invocation.input,
    ))
    .await;
    finish_tool_part(
        state,
        directory,
        session_id,
        &assistant_id,
        &invocation,
        result,
    );

    if let Value::Object(map) = &mut assistant {
        let created = map
            .get("time")
            .and_then(|time| time.get("created"))
            .cloned()
            .unwrap_or(Value::Null);
        map.insert(String::from("finish"), json!("tool_calls"));
        map.insert(
            String::from("time"),
            json!({ "created": created, "completed": clock::now_ms() }),
        );
    }
    session::update_message(state, directory, &assistant);

    drive_session(state, directory, session_id, worktree, cwd)
        .await
        .map_err(CommandFailure::from)
}

#[cfg(test)]
#[path = "prompt_subtask_command_tests.rs"]
mod tests;
