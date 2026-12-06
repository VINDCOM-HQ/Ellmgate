use std::collections::HashMap;

use ellmgate_gateway_api::turn_events::ToolRunStatus;
use serde_json::{Map, Value, json};

use crate::clock;
use crate::gateway::GatewayToolEvent;
use crate::id_mint;

pub const GATEWAY_EXECUTOR: &str = "gateway";
pub const SUBAGENT_TOOL: &str = "task";
const EXECUTOR_FIELD: &str = "executor";

pub struct PartScope<'a> {
    pub session_id: &'a str,
    pub message_id: &'a str,
}

struct Running {
    part: Value,
    output: String,
}

#[derive(Default)]
pub struct GatewayToolParts {
    running: HashMap<String, Running>,
}

#[must_use]
pub fn is_gateway_run(part: &Value) -> bool {
    part.get(EXECUTOR_FIELD).and_then(Value::as_str) == Some(GATEWAY_EXECUTOR)
}

fn started_part(scope: &PartScope<'_>, call_id: &str, tool: &str, input: Value) -> Value {
    json!({
        "id": id_mint::mint_string(id_mint::EidKind::Block),
        "messageId": scope.message_id,
        "sessionId": scope.session_id,
        "type": "tool",
        "tool": tool,
        "callId": call_id,
        EXECUTOR_FIELD: GATEWAY_EXECUTOR,
        "state": {
            "status": "running",
            "input": input,
            "time": { "start": clock::now_ms() },
        },
    })
}

fn state_field(part: &Value, key: &str) -> Value {
    part.get("state")
        .and_then(|state| state.get(key))
        .cloned()
        .unwrap_or(Value::Null)
}

fn with_state(part: &Value, state: Value) -> Value {
    let mut fields = part.as_object().cloned().unwrap_or_else(Map::new);
    fields.insert(String::from("state"), state);
    Value::Object(fields)
}

fn finished(running: Running, status: ToolRunStatus, failure: Option<String>) -> Value {
    let input = state_field(&running.part, "input");
    let start = state_field(&running.part, "time")
        .get("start")
        .cloned()
        .unwrap_or(Value::Null);
    let time = json!({ "start": start, "end": clock::now_ms() });
    let tool = running.part.get("tool").cloned().unwrap_or(Value::Null);
    let state = match (status, failure) {
        (ToolRunStatus::Done, None) => json!({
            "status": "completed",
            "input": input,
            "output": running.output,
            "title": tool,
            "time": time,
        }),
        (_, failure) => json!({
            "status": "error",
            "input": input,
            "error": failure.unwrap_or_else(|| String::from("The gateway tool call failed.")),
            "time": time,
        }),
    };
    with_state(&running.part, state)
}

impl GatewayToolParts {
    fn start(&mut self, call_id: String, part: Value) -> Option<Value> {
        let snapshot = part.clone();
        self.running.insert(
            call_id,
            Running {
                part,
                output: String::new(),
            },
        );
        Some(snapshot)
    }

    fn finish(
        &mut self,
        call_id: &str,
        status: ToolRunStatus,
        failure: Option<String>,
    ) -> Option<Value> {
        self.running
            .remove(call_id)
            .map(|running| finished(running, status, failure))
    }

    pub fn apply(&mut self, scope: &PartScope<'_>, event: GatewayToolEvent) -> Option<Value> {
        match event {
            GatewayToolEvent::Started(started) => {
                let part = started_part(scope, &started.id, &started.tool_name, json!({}));
                self.start(started.id, part)
            }
            GatewayToolEvent::Ended(ended) => self.finish(&ended.id, ended.status, None),
            GatewayToolEvent::SubagentStarted(started) => {
                let input = json!({
                    "subagent_type": started.subagent_type,
                    "description": started.description,
                    "prompt": started.prompt,
                });
                let part = started_part(scope, &started.id, SUBAGENT_TOOL, input);
                self.start(started.id, part)
            }
            GatewayToolEvent::SubagentDelta(delta) => {
                if let Some(running) = self.running.get_mut(&delta.id) {
                    running.output.push_str(&delta.content);
                }
                None
            }
            GatewayToolEvent::SubagentDone(done) => self.finish(&done.id, done.status, None),
            GatewayToolEvent::SubagentFailed(failed) => {
                self.finish(&failed.id, ToolRunStatus::Error, Some(failed.message))
            }
        }
    }

    pub fn abandon(self) -> Vec<Value> {
        self.running
            .into_values()
            .map(|running| {
                finished(
                    running,
                    ToolRunStatus::Error,
                    Some(String::from(
                        "The turn ended before the gateway tool call finished.",
                    )),
                )
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "gateway_tool_parts_tests.rs"]
mod tests;
