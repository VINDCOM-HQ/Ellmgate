use super::*;

#[derive(Clone, Debug, Deserialize)]
pub(super) struct TaskToolArgsRaw {
    pub(super) description: String,
    pub(super) prompt: Option<String>,
    pub(super) subagent_type: String,
}

#[derive(Clone, Debug)]
pub(super) struct TaskToolArgs {
    pub(super) description: String,
    pub(super) prompt: String,
    pub(super) subagent_type: String,
}

pub(super) fn parse_task_tool_args(arguments: &str) -> Option<TaskToolArgs> {
    let raw: TaskToolArgsRaw = serde_json::from_str(arguments).ok()?;
    let description = raw.description.trim();
    if description.is_empty() {
        return None;
    }
    let subagent_type = raw.subagent_type.trim();
    if subagent_type.is_empty() {
        return None;
    }
    let prompt = raw
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(description)
        .to_string();
    Some(TaskToolArgs {
        description: description.to_string(),
        prompt,
        subagent_type: subagent_type.to_string(),
    })
}

pub(super) fn task_tool_parse_error_message(arguments: &str) -> String {
    let value: serde_json::Value = match serde_json::from_str(arguments) {
        Ok(value) => value,
        Err(_) => return "Invalid task tool arguments: expected a JSON object".to_string(),
    };
    let Some(object) = value.as_object() else {
        return "Invalid task tool arguments: expected a JSON object".to_string();
    };
    let mut missing = Vec::new();
    for key in ["description", "subagent_type"] {
        let valid = object
            .get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());
        if !valid {
            missing.push(key);
        }
    }
    if missing.is_empty() {
        "Invalid task tool arguments".to_string()
    } else {
        format!(
            "Invalid task tool arguments: missing or empty {}",
            missing.join(", ")
        )
    }
}

pub(super) fn task_tool_missing_fields(
    arguments: &str,
) -> Vec<ellmgate_gateway_api::turn_events::TaskArgumentField> {
    use ellmgate_gateway_api::turn_events::TaskArgumentField;
    let Ok(serde_json::Value::Object(object)) =
        serde_json::from_str::<serde_json::Value>(arguments)
    else {
        return vec![
            TaskArgumentField::Description,
            TaskArgumentField::SubagentType,
        ];
    };
    [
        ("description", TaskArgumentField::Description),
        ("subagent_type", TaskArgumentField::SubagentType),
    ]
    .into_iter()
    .filter(|(key, _)| {
        object
            .get(*key)
            .and_then(|value| value.as_str())
            .is_none_or(|value| value.trim().is_empty())
    })
    .map(|(_, field)| field)
    .collect()
}

pub(super) fn task_tool_error_record(
    tc: &ToolCall,
    message: String,
    subagent_type: Option<String>,
    description: Option<String>,
    prompt: Option<String>,
) -> ToolTurnRecord {
    ToolTurnRecord {
        tool_name: tc.function.name.clone(),
        tool_call_id: tc.id.clone(),
        subagent_type,
        description,
        prompt,
        arguments: tc.function.arguments.clone(),
        content: format!("Tool failed: {message}"),
        status: "error".to_string(),
        is_mcp: false,
        mcp_transport_failure: None,
        approval_required: false,
        policy_block: None,
    }
}
