use super::queue::Entry;
use crate::console_contract::{AUDIT_BLOCK_DETAILS, AUDIT_POLICY_ACTIONS, AUDIT_SIGNED_RECORDS};
use crate::device_api::audit_batch::{DeviceAuditEvent, ToolCallAction, ToolCallDetails};

const fn action_contract(action: ToolCallAction) -> u32 {
    match action {
        ToolCallAction::RepeatedBlock
        | ToolCallAction::ElevatedRefused
        | ToolCallAction::ElevatedSession => AUDIT_POLICY_ACTIONS,
        ToolCallAction::Allowed
        | ToolCallAction::Denied
        | ToolCallAction::AskApproved
        | ToolCallAction::AskRejected
        | ToolCallAction::Executed => 0,
    }
}

fn details_contract(details: &ToolCallDetails) -> u32 {
    if details.class.is_some() || details.blocks.is_some() || details.limit.is_some() {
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
