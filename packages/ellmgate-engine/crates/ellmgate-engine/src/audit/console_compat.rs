use super::queue::Entry;
use crate::console_contract::{
    AUDIT_BLOCK_DETAILS, AUDIT_HARNESS_ACTIONS, AUDIT_POLICY_ACTIONS, AUDIT_SIGNED_RECORDS,
};
use crate::device_api::audit_batch::{DeviceAuditEvent, ToolCallAction, ToolCallDetails};

const fn action_contract(action: ToolCallAction) -> u32 {
    match action {
        ToolCallAction::RepeatedBlock
        | ToolCallAction::ElevatedRefused
        | ToolCallAction::ElevatedSession => AUDIT_POLICY_ACTIONS,
        ToolCallAction::TriggerFired
        | ToolCallAction::TriggerRefused
        | ToolCallAction::LoopStarted
        | ToolCallAction::LoopCandidate
        | ToolCallAction::LoopSelected
        | ToolCallAction::LoopFinished
        | ToolCallAction::LessonStored
        | ToolCallAction::LessonRefused
        | ToolCallAction::LessonRetired => AUDIT_HARNESS_ACTIONS,
        ToolCallAction::Allowed
        | ToolCallAction::Denied
        | ToolCallAction::AskApproved
        | ToolCallAction::AskRejected
        | ToolCallAction::Executed => 0,
    }
}

fn details_contract(details: &ToolCallDetails) -> u32 {
    if details.index.is_some() || details.cost_micro_usd.is_some() || details.tokens.is_some() {
        AUDIT_HARNESS_ACTIONS
    } else if details.class.is_some() || details.blocks.is_some() || details.limit.is_some() {
        AUDIT_BLOCK_DETAILS
    } else {
        0
    }
}

pub(crate) fn required_contract(entry: &Entry) -> u32 {
    let signed = if entry.record.is_some() {
        AUDIT_SIGNED_RECORDS
    } else {
        0
    };
    let event = match &entry.event {
        DeviceAuditEvent::ToolCall(tool) => {
            action_contract(tool.action).max(details_contract(&tool.details))
        }
        DeviceAuditEvent::Client(_) => 0,
    };
    signed.max(event)
}

pub(crate) fn sendable(entry: &Entry, advertised: Option<u32>) -> bool {
    crate::console_contract::accepts(advertised, required_contract(entry))
}

#[cfg(test)]
#[path = "console_compat_tests.rs"]
mod tests;
