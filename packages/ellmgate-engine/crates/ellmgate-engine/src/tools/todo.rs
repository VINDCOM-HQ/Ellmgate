use serde_json::{Value, json};

use ellmgate_engine_api::session::PlanItem;
use ellmgate_engine_api::tool_metadata::TodoMetadata;

use super::{ToolContext, ToolResult};
use crate::storage::Storage;

pub const DESCRIPTION: &str = include_str!("../../assets/tools/todowrite.txt");

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    crate::ids::require(&ctx.session_id, crate::ids::IdKind::Session, "sessionId")?;
    let todos = args
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let storage = Storage::resolve()?;
    storage.repository()?.set_todo(
        &crate::store::workspace_of(&ctx.directory),
        &ctx.session_id,
        &Value::Array(todos.clone()),
    )?;
    crate::event_hub::publish(
        &ctx.directory,
        crate::event_kind::EventKind::PlanChanged,
        json!({ "sessionId": ctx.session_id, "todos": todos }),
    );

    let incomplete = todos
        .iter()
        .filter(|todo| todo.get("status").and_then(Value::as_str) != Some("completed"))
        .count();
    let output = serde_json::to_string_pretty(&Value::Array(todos.clone())).unwrap_or_default();
    Ok(ToolResult {
        title: format!("{incomplete} todos"),
        output,
        metadata: Some(super::ToolMetadata::Todo(TodoMetadata {
            todos: todos
                .iter()
                .filter_map(|todo| serde_json::from_value::<PlanItem>(todo.clone()).ok())
                .collect(),
        })),
    })
}

#[cfg(test)]
#[path = "todo_tests.rs"]
mod tests;
