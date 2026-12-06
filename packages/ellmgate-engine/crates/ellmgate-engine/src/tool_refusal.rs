use ellmgate_engine_api::block::ToolFailure;

pub const POLICY_DENIAL_MESSAGE: &str = "Organisation Policy Denial";
pub const QUESTION_DISMISSED_MESSAGE: &str = "The user dismissed this question";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolRefusal {
    pub failure: ToolFailure,
    pub feedback: Option<String>,
    message: String,
    reason: Option<String>,
}

impl std::fmt::Display for ToolRefusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ToolRefusal {}

fn refusal(failure: ToolFailure, feedback: Option<String>, message: String) -> anyhow::Error {
    anyhow::Error::new(ToolRefusal {
        failure,
        feedback,
        message,
        reason: None,
    })
}

pub fn permission_denied_by(denial: &crate::permission::Denial) -> anyhow::Error {
    anyhow::Error::new(ToolRefusal {
        failure: ToolFailure::PermissionDenied,
        feedback: None,
        message: String::from(POLICY_DENIAL_MESSAGE),
        reason: Some(denial_reason(denial)),
    })
}

pub fn permission_rejected(feedback: Option<&str>) -> anyhow::Error {
    refusal(
        ToolFailure::PermissionRejected,
        feedback.map(str::to_string),
        crate::permission::rejection_error_message(feedback),
    )
}

pub fn question_dismissed() -> anyhow::Error {
    refusal(
        ToolFailure::QuestionDismissed,
        None,
        String::from(QUESTION_DISMISSED_MESSAGE),
    )
}

pub fn policy_denied(message: String) -> anyhow::Error {
    refusal(ToolFailure::PolicyDenied, None, message)
}

pub fn from_decision(decision: crate::permission::Decision) -> Option<anyhow::Error> {
    match decision {
        crate::permission::Decision::Allowed => None,
        crate::permission::Decision::Denied(denial) => Some(permission_denied_by(&denial)),
        crate::permission::Decision::Rejected(message) => {
            Some(permission_rejected(message.as_deref()))
        }
    }
}

pub fn failure_of(error: &anyhow::Error) -> (ToolFailure, Option<String>) {
    if let Some(refused) = error.downcast_ref::<ToolRefusal>() {
        return (refused.failure, refused.feedback.clone());
    }
    match error.downcast_ref::<crate::mcp_client::DispatchFailure>() {
        Some(
            crate::mcp_client::DispatchFailure::Denied
            | crate::mcp_client::DispatchFailure::DefinitionDrift { .. }
            | crate::mcp_client::DispatchFailure::GateRequired { .. },
        ) => (ToolFailure::PolicyDenied, None),
        _ => (ToolFailure::Error, None),
    }
}

const MODEL_DIRECTIVES: [&str; 1] = ["Do not try to reach it another way."];
const MAX_SHOWN_RULE_CHARS: usize = 120;

fn shown_rule_text(text: &str) -> String {
    let single_line: String = text
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let trimmed = single_line.trim();
    if trimmed.chars().count() <= MAX_SHOWN_RULE_CHARS {
        return trimmed.to_string();
    }
    let cut: String = trimmed.chars().take(MAX_SHOWN_RULE_CHARS).collect();
    format!("{}...", cut.trim_end())
}

fn rule_subject(denial: &crate::permission::Denial) -> String {
    let permission = shown_rule_text(&denial.permission);
    let pattern = shown_rule_text(&denial.pattern);
    if pattern.is_empty() || pattern == "*" {
        permission
    } else {
        format!("{permission} \"{pattern}\"")
    }
}

pub fn denial_reason(denial: &crate::permission::Denial) -> String {
    let subject = rule_subject(denial);
    match denial.source {
        crate::permission::DenialSource::Organisation => {
            format!("Blocked by your organisation's policy: {subject} is not allowed.")
        }
        crate::permission::DenialSource::Agent => {
            format!("Blocked by this agent's permissions: {subject} is not allowed.")
        }
        crate::permission::DenialSource::BuiltIn => {
            format!("Blocked by a built-in permission rule: {subject} is not allowed.")
        }
    }
}

pub fn without_model_directives(text: &str) -> String {
    MODEL_DIRECTIVES
        .iter()
        .fold(text.to_string(), |remaining, directive| {
            remaining.replace(directive, "")
        })
        .trim()
        .to_string()
}

pub fn person_reason(error: &anyhow::Error) -> Option<String> {
    let text = error.to_string();
    let reason = error
        .downcast_ref::<ToolRefusal>()
        .and_then(|refused| refused.reason.clone())
        .unwrap_or_else(|| without_model_directives(&text));
    (!reason.is_empty() && reason != text).then_some(reason)
}

pub fn failed_state(
    input: &serde_json::Value,
    error: &anyhow::Error,
    start: serde_json::Value,
    end: u64,
) -> serde_json::Value {
    let (failure, feedback) = failure_of(error);
    let mut state = serde_json::json!({
        "status": "error",
        "input": input,
        "error": error.to_string(),
        "failure": failure_wire(failure),
        "time": { "start": start, "end": end },
    });
    if let Some(object) = state.as_object_mut() {
        if let Some(feedback) = feedback {
            object.insert(String::from("feedback"), serde_json::json!(feedback));
        }
        if let Some(reason) = person_reason(error) {
            object.insert(String::from("reason"), serde_json::json!(reason));
        }
    }
    state
}

pub const fn failure_wire(failure: ToolFailure) -> &'static str {
    match failure {
        ToolFailure::Error => "error",
        ToolFailure::PermissionRejected => "permission_rejected",
        ToolFailure::PermissionDenied => "permission_denied",
        ToolFailure::QuestionDismissed => "question_dismissed",
        ToolFailure::PolicyDenied => "policy_denied",
    }
}

#[cfg(test)]
#[path = "tool_refusal_tests.rs"]
mod tests;
