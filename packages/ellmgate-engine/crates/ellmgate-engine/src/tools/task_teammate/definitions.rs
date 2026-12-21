use serde_json::{Value, json};

use crate::agent;

const TASK_DESC: &str = include_str!("../../../assets/tools/task.txt");
const TEAMMATE_DESC: &str = include_str!("../../../assets/tools/teammate.txt");

fn dispatchable(agent_value: &Value) -> bool {
    agent_value.get("mode").and_then(Value::as_str) != Some("primary")
        && agent_value.get("hidden").and_then(Value::as_bool) != Some(true)
}

pub(super) fn render_agents(directory: &str) -> Vec<Value> {
    agent::agents_all(directory)
        .into_iter()
        .filter(dispatchable)
        .collect()
}

fn listed(agent_value: &Value, targets: Option<&[String]>) -> bool {
    let name = agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    targets.is_none_or(|targets| crate::harness::targets::lists(targets, name, agent_value))
}

fn agent_line(agent_value: &Value) -> String {
    let name = agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let description = agent_value
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("Dispatch this agent only when the user names it.");
    format!("- {name}: {description}")
}

fn description_with_agents(template: &str, directory: &str, targets: Option<&[String]>) -> String {
    let list = render_agents(directory)
        .iter()
        .filter(|agent_value| listed(agent_value, targets))
        .map(agent_line)
        .collect::<Vec<_>>()
        .join("\n");
    template.replace("{agents}", &list)
}

pub fn definitions(directory: &str) -> Vec<Value> {
    definitions_for(directory, None)
}

pub(crate) fn definitions_for(directory: &str, targets: Option<&[String]>) -> Vec<Value> {
    vec![
        task_definition(directory, targets),
        teammate_definition(directory, targets),
    ]
}

fn task_definition(directory: &str, targets: Option<&[String]>) -> Value {
    json!({
            "type": "function",
            "function": {
                "name": "task",
                "description": description_with_agents(TASK_DESC, directory, targets),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "description": { "type": "string", "description": "Three-to-five word label shown while the sub-agent works" },
                        "prompt": { "type": "string", "description": "Everything the sub-agent needs to do the work: goal, context, files and expected output" },
                        "subagent_type": { "type": "string", "description": "Name of the listed agent that takes the work" },
                        "task_id": { "type": "string", "description": "Id returned by an earlier task call; pass it to carry on in that sub-agent session, or leave it out to open a new session" },
                        "command": { "type": "string", "description": "Slash command that led to this call, when there was one" },
                        "background": { "type": "boolean", "description": "Hand back a task_id at once and keep the sub-agent working detached; /tasks reports progress and /kill stops it" },
                        "scope": { "type": "array", "items": { "type": "string" }, "description": "Project-relative paths or globs the sub-agent may change; changes elsewhere are refused" },
                        "acceptance_criteria": { "type": "string", "description": "Conditions the finished work must meet; the sub-agent is told to meet each one before it reports back" }
                    },
                    "required": ["description", "prompt", "subagent_type"],
                    "additionalProperties": false
                }
            }
    })
}

fn teammate_definition(directory: &str, targets: Option<&[String]>) -> Value {
    json!({
            "type": "function",
            "function": {
                "name": "teammate",
                "description": description_with_agents(TEAMMATE_DESC, directory, targets),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "tasks": {
                            "type": "array",
                            "minItems": 2,
                            "description": "Two or more pieces of work for teammates; entries without dependsOn start together, and dependsOn orders the rest into waves that receive earlier results",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "id": { "type": "string", "description": "Label other entries use in dependsOn; the entry's index when omitted" },
                                    "description": { "type": "string", "description": "Three-to-five word label for this teammate" },
                                    "prompt": { "type": "string", "description": "Full brief for this teammate, written so it can work without asking" },
                                    "subagent_type": { "type": "string", "description": "Name of the listed agent this teammate runs as" },
                                    "dependsOn": { "type": "array", "items": { "type": "string" }, "description": "Entry ids to wait for; their results arrive with this brief. Leave it out to start straight away" },
                                    "scope": { "type": "array", "items": { "type": "string" }, "description": "Project-relative paths or globs this teammate may change; changes elsewhere are refused, and teammates with overlapping or no scopes run one after another" }
                                },
                                "required": ["description", "prompt", "subagent_type"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["tasks"],
                    "additionalProperties": false
                }
            }
    })
}

fn narrowed(directory: &str, definition: Value, targets: &[String]) -> Value {
    let name = definition
        .get("function")
        .and_then(|function| function.get("name"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if !super::is_task_or_teammate(&name) {
        return definition;
    }
    definitions_for(directory, Some(targets))
        .into_iter()
        .find(|fresh| fresh["function"]["name"] == name.as_str())
        .unwrap_or(definition)
}

pub fn with_targets(directory: &str, agent: &str, defs: Vec<Value>) -> Vec<Value> {
    let Some(targets) = crate::harness::limits::delegation(agent).targets else {
        return defs;
    };
    defs.into_iter()
        .map(|definition| narrowed(directory, definition, &targets))
        .collect()
}

#[cfg(test)]
#[path = "definitions_tests.rs"]
mod tests;
