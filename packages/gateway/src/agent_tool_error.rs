use crate::error::GatewayError;
use ellmgate_gateway_api::turn_events::SubagentFailureCode;

pub const SUBAGENT_FAILED_MESSAGE: &str = "Sub-agent task failed";
pub const SUBAGENT_CONSOLE_UNAVAILABLE_MESSAGE: &str =
    "Sub-agent task failed: the admin console is unavailable";

#[must_use]
pub fn subagent_failure_code(error: &anyhow::Error) -> SubagentFailureCode {
    match error
        .chain()
        .find_map(|cause| cause.downcast_ref::<GatewayError>())
    {
        Some(GatewayError::AdminConsoleUnavailable) => SubagentFailureCode::ConsoleUnavailable,
        _ => SubagentFailureCode::SubagentFailed,
    }
}

#[must_use]
pub fn subagent_failed_message(error: &anyhow::Error) -> &'static str {
    subagent_failure_code(error).message()
}

pub fn agent_tool_error_message(error: &anyhow::Error) -> String {
    if let Some(root) = error.chain().last() {
        let root_msg = root.to_string();
        if !root_msg.trim().is_empty() {
            return root_msg;
        }
    }
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_subagent_failure_event_carries_fixed_text_never_the_cause() {
        let error: anyhow::Error =
            GatewayError::Internal(anyhow::anyhow!("secret detail 42")).into();
        assert_eq!(subagent_failed_message(&error), SUBAGENT_FAILED_MESSAGE);
        assert_eq!(
            subagent_failure_code(&error),
            SubagentFailureCode::SubagentFailed
        );
        let unavailable: anyhow::Error = GatewayError::AdminConsoleUnavailable.into();
        let unavailable = unavailable.context("managed task tool stream failed");
        assert_eq!(
            subagent_failed_message(&unavailable),
            SUBAGENT_CONSOLE_UNAVAILABLE_MESSAGE
        );
    }

    #[test]
    fn surfaces_root_cause_instead_of_wrapper_context() {
        let error: anyhow::Error = GatewayError::AdminConsoleUnavailable.into();
        let error = error.context("managed task tool stream failed");
        assert_eq!(
            agent_tool_error_message(&error),
            "admin console unavailable"
        );
    }

    #[test]
    fn returns_internal_message() {
        let error: anyhow::Error =
            GatewayError::Internal(anyhow::anyhow!("task stream ended without output")).into();
        assert_eq!(
            agent_tool_error_message(&error),
            "task stream ended without output"
        );
    }
}
