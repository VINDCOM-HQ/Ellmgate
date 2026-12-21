use serde_json::Value;

use super::{MachineInfo, NIL_TENANT_ID, unattributed_actor, withheld_machine};
use crate::device_api::audit_batch::{
    AuditAgentType, RuleSource, ToolCallAction, ToolCallAuditEvent, ToolCallCategory,
    ToolCallDetails,
};
use crate::harness_audit::HarnessAction;

const MICROS_PER_USD: f64 = 1_000_000.0;

pub(crate) const fn tool_call_action(action: HarnessAction) -> ToolCallAction {
    match action {
        HarnessAction::TriggerFired => ToolCallAction::TriggerFired,
        HarnessAction::TriggerRefused => ToolCallAction::TriggerRefused,
        HarnessAction::LoopStarted => ToolCallAction::LoopStarted,
        HarnessAction::LoopCandidate => ToolCallAction::LoopCandidate,
        HarnessAction::LoopSelected => ToolCallAction::LoopSelected,
        HarnessAction::LoopFinished => ToolCallAction::LoopFinished,
        HarnessAction::LessonStored => ToolCallAction::LessonStored,
        HarnessAction::LessonRefused => ToolCallAction::LessonRefused,
        HarnessAction::LessonRetired => ToolCallAction::LessonRetired,
    }
}

pub(crate) const fn harness_action(action: ToolCallAction) -> Option<HarnessAction> {
    match action {
        ToolCallAction::TriggerFired => Some(HarnessAction::TriggerFired),
        ToolCallAction::TriggerRefused => Some(HarnessAction::TriggerRefused),
        ToolCallAction::LoopStarted => Some(HarnessAction::LoopStarted),
        ToolCallAction::LoopCandidate => Some(HarnessAction::LoopCandidate),
        ToolCallAction::LoopSelected => Some(HarnessAction::LoopSelected),
        ToolCallAction::LoopFinished => Some(HarnessAction::LoopFinished),
        ToolCallAction::LessonStored => Some(HarnessAction::LessonStored),
        ToolCallAction::LessonRefused => Some(HarnessAction::LessonRefused),
        ToolCallAction::LessonRetired => Some(HarnessAction::LessonRetired),
        ToolCallAction::Allowed
        | ToolCallAction::Denied
        | ToolCallAction::AskApproved
        | ToolCallAction::AskRejected
        | ToolCallAction::Executed
        | ToolCallAction::RepeatedBlock
        | ToolCallAction::ElevatedRefused
        | ToolCallAction::ElevatedSession => None,
    }
}

pub(crate) fn needs_full_detail(action: ToolCallAction) -> bool {
    harness_action(action).is_some_and(HarnessAction::needs_full_detail)
}

fn text(properties: &Value, key: &str) -> String {
    properties
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn cost_micro_usd(properties: &Value) -> Option<u64> {
    let cost = properties.get("costUsd").and_then(Value::as_f64)?;
    (cost.is_finite() && cost >= 0.0).then(|| (cost * MICROS_PER_USD).round() as u64)
}

fn details(properties: &Value) -> ToolCallDetails {
    ToolCallDetails {
        session_id: text(properties, "sessionId"),
        tool_name: text(properties, "subject"),
        rule_source: RuleSource::Default,
        pattern: None,
        outcome: None,
        latency_ms: None,
        class: Some(text(properties, "outcome")).filter(|outcome| !outcome.is_empty()),
        blocks: None,
        limit: None,
        index: properties
            .get("index")
            .and_then(Value::as_u64)
            .and_then(|index| u32::try_from(index).ok()),
        cost_micro_usd: cost_micro_usd(properties),
        tokens: properties.get("tokens").and_then(Value::as_u64),
    }
}

pub(crate) fn event(
    properties: &Value,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
) -> Option<ToolCallAuditEvent> {
    let action = properties
        .get("action")
        .and_then(Value::as_str)
        .and_then(HarnessAction::from_name)?;
    Some(ToolCallAuditEvent {
        event_id: action.event_id(),
        timestamp: crate::clock::iso8601_millis(crate::clock::now_ms()),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: ToolCallCategory::ToolCall,
        action: tool_call_action(action),
        details: details(properties),
    })
}

#[cfg(test)]
#[path = "harness_tests.rs"]
mod tests;
