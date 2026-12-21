use ellmgate_engine_api::block::{RefusalClass, RefusalSource, ToolFailure};

pub const POLICY_DENIAL_MESSAGE: &str = "Organisation Policy Denial";
pub const QUESTION_DISMISSED_MESSAGE: &str = "The user dismissed this question";
pub const NOT_RUN_BY_POLICY_MESSAGE: &str = "not run: turn ended by organisation policy";

pub fn organisation_refusal_text() -> &'static str {
    crate::refusal_classes::person_text()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolRefusal {
    pub failure: ToolFailure,
    pub feedback: Option<String>,
    message: String,
    reason: Option<String>,
    source: Option<RefusalSource>,
    detail: Option<String>,
    class: Option<RefusalClass>,
    rule: Option<DeniedRule>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeniedRule {
    pub permission: String,
    pub pattern: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrganisationBlock {
    pub class: RefusalClass,
    pub rule: Option<DeniedRule>,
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
        source: None,
        detail: None,
        class: None,
        rule: None,
    })
}

const fn refusal_source(source: crate::permission::DenialSource) -> RefusalSource {
    match source {
        crate::permission::DenialSource::Organisation => RefusalSource::Organisation,
        crate::permission::DenialSource::Agent => RefusalSource::Agent,
        crate::permission::DenialSource::BuiltIn => RefusalSource::BuiltIn,
    }
}

pub fn permission_denied_by(denial: &crate::permission::Denial) -> anyhow::Error {
    if denial.permission == crate::protected_locations::PERMISSION
        || denial.permission == crate::delegation::READ_ONLY_SHELL_PERMISSION
    {
        return limit_reached(denial.pattern.clone());
    }
    let source = refusal_source(denial.source);
    let refusal = match source {
        RefusalSource::Organisation => {
            let class = class_of_permission(&denial.permission, &denial.pattern);
            ToolRefusal {
                failure: ToolFailure::PermissionDenied,
                feedback: None,
                message: blocked_sentence(class),
                reason: Some(String::from(organisation_refusal_text())),
                source: Some(source),
                detail: Some(organisation_detail(denial)),
                class: Some(class),
                rule: Some(DeniedRule {
                    permission: denial.permission.clone(),
                    pattern: denial.pattern.clone(),
                }),
            }
        }
        RefusalSource::Agent | RefusalSource::BuiltIn => ToolRefusal {
            failure: ToolFailure::PermissionDenied,
            feedback: None,
            message: String::from(POLICY_DENIAL_MESSAGE),
            reason: Some(denial_reason(denial)),
            source: Some(source),
            detail: None,
            class: None,
            rule: None,
        },
    };
    anyhow::Error::new(refusal)
}

pub fn elevated_model_text() -> String {
    crate::refusal_classes::model_text(RefusalClass::ElevatedExecution)
}

pub fn elevated_person_text() -> String {
    String::from(crate::refusal_classes::class_person_text(
        RefusalClass::ElevatedExecution,
    ))
}

pub fn elevated_refused() -> anyhow::Error {
    anyhow::Error::new(ToolRefusal {
        failure: ToolFailure::PermissionDenied,
        feedback: None,
        message: elevated_model_text(),
        reason: Some(elevated_person_text()),
        source: Some(RefusalSource::Organisation),
        detail: None,
        class: Some(RefusalClass::ElevatedExecution),
        rule: None,
    })
}

pub fn limit_reached(message: String) -> anyhow::Error {
    anyhow::Error::new(ToolRefusal {
        failure: ToolFailure::PermissionDenied,
        feedback: None,
        message,
        reason: None,
        source: Some(RefusalSource::BuiltIn),
        detail: None,
        class: None,
        rule: None,
    })
}

pub fn not_run_by_policy() -> anyhow::Error {
    refusal(
        ToolFailure::Error,
        None,
        String::from(NOT_RUN_BY_POLICY_MESSAGE),
    )
}

pub(crate) fn capability_class(capability: crate::capability::Capability) -> RefusalClass {
    use crate::capability::Capability;
    match capability {
        Capability::FileDelete => RefusalClass::FileDelete,
        Capability::FileWrite => RefusalClass::FileWrite,
        Capability::FilePermission => RefusalClass::FilePermission,
        Capability::NetworkOutbound => RefusalClass::NetworkOutbound,
        Capability::NetworkListen => RefusalClass::NetworkListen,
        Capability::ProcessControl => RefusalClass::ProcessControl,
        Capability::PackageInstall => RefusalClass::PackageInstall,
        Capability::SystemAdmin => RefusalClass::SystemAdmin,
        Capability::PrivilegeEscalation => RefusalClass::PrivilegeEscalation,
        Capability::ArbitraryCode => RefusalClass::ArbitraryCode,
        Capability::ContainerExec => RefusalClass::ContainerExec,
        Capability::GitDestructive => RefusalClass::GitDestructive,
        Capability::DestructiveIo => RefusalClass::DestructiveIo,
        Capability::DiskWriteBulk => RefusalClass::DiskWriteBulk,
        Capability::PersistenceWrite => RefusalClass::FileWrite,
        Capability::RootDelete => RefusalClass::FileDelete,
        Capability::CredentialStoreWrite => RefusalClass::FileWrite,
    }
}

pub fn class_of_permission(permission: &str, pattern: &str) -> RefusalClass {
    if let Some(capability) = crate::capability::Capability::from_permission(permission) {
        return capability_class(capability);
    }
    match permission {
        "control:read_only" => RefusalClass::ReadOnly,
        "control:no_shell" => RefusalClass::NoShell,
        "control:unanalysed" => RefusalClass::Opaque,
        crate::capability::controls::ENGINE_TOO_OLD_PERMISSION => RefusalClass::ReadOnly,
        "edit" | "write" | "apply_patch" | "patch" | "office_write" => RefusalClass::FileWrite,
        "read" | "glob" | "grep" | "list" => RefusalClass::FileRead,
        "webfetch" | "websearch" | "web_search" => RefusalClass::NetworkOutbound,
        "bash" if pattern.trim().is_empty() || pattern.trim() == "*" => RefusalClass::NoShell,
        "bash" => RefusalClass::Command,
        _ => RefusalClass::Tool,
    }
}

pub fn blocked_sentence(class: RefusalClass) -> String {
    crate::refusal_classes::model_text(class)
}

pub fn class_label(class: RefusalClass) -> String {
    String::from(crate::refusal_classes::label(class.as_str()))
}

pub fn organisation_block_of(error: &anyhow::Error) -> Option<OrganisationBlock> {
    if let Some(refused) = error.downcast_ref::<ToolRefusal>() {
        if refused.source != Some(RefusalSource::Organisation) {
            return None;
        }
        return Some(OrganisationBlock {
            class: refused.class.unwrap_or(RefusalClass::Tool),
            rule: refused.rule.clone(),
        });
    }
    dispatch_failure(error).map(|_| OrganisationBlock {
        class: RefusalClass::Tool,
        rule: None,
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
    let detail = without_model_directives(&message);
    anyhow::Error::new(ToolRefusal {
        failure: ToolFailure::PolicyDenied,
        feedback: None,
        message,
        reason: Some(String::from(organisation_refusal_text())),
        source: Some(RefusalSource::Organisation),
        detail: (!detail.is_empty()).then_some(detail),
        class: Some(RefusalClass::NetworkOutbound),
        rule: None,
    })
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

fn dispatch_failure(error: &anyhow::Error) -> Option<&crate::mcp_client::DispatchFailure> {
    error
        .downcast_ref::<crate::mcp_client::DispatchFailure>()
        .filter(|failure| {
            matches!(
                failure,
                crate::mcp_client::DispatchFailure::Denied
                    | crate::mcp_client::DispatchFailure::DefinitionDrift { .. }
                    | crate::mcp_client::DispatchFailure::GateRequired { .. }
            )
        })
}

pub fn failure_of(error: &anyhow::Error) -> (ToolFailure, Option<String>) {
    if let Some(refused) = error.downcast_ref::<ToolRefusal>() {
        return (refused.failure, refused.feedback.clone());
    }
    if dispatch_failure(error).is_some() {
        return (ToolFailure::PolicyDenied, None);
    }
    (ToolFailure::Error, None)
}

pub fn refusal_of(error: &anyhow::Error) -> Option<(RefusalSource, Option<String>)> {
    if let Some(refused) = error.downcast_ref::<ToolRefusal>() {
        return refused
            .source
            .map(|source| (source, refused.detail.clone()));
    }
    let failure = dispatch_failure(error)?;
    let detail = match failure {
        crate::mcp_client::DispatchFailure::Denied => None,
        other => Some(other.model_message().to_string()),
    };
    Some((RefusalSource::Organisation, detail))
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
    let permission = crate::capability::Capability::from_permission(&denial.permission)
        .map(|capability| capability.activity().to_string())
        .unwrap_or_else(|| shown_rule_text(&denial.permission));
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
        crate::permission::DenialSource::Organisation => String::from(organisation_refusal_text()),
        crate::permission::DenialSource::Agent => {
            format!("Blocked by this agent's permissions: {subject} is not allowed.")
        }
        crate::permission::DenialSource::BuiltIn => {
            format!("Blocked by a built-in permission rule: {subject} is not allowed.")
        }
    }
}

pub fn organisation_detail(denial: &crate::permission::Denial) -> String {
    if denial.permission == crate::capability::controls::ENGINE_TOO_OLD_PERMISSION {
        return String::from(crate::provision::ENGINE_UPDATE_REQUIRED_MESSAGE);
    }
    format!(
        "Your organisation's policy does not allow {}.",
        rule_subject(denial)
    )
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
    let reason = match error.downcast_ref::<ToolRefusal>() {
        Some(refused) => refused
            .reason
            .clone()
            .unwrap_or_else(|| without_model_directives(&text)),
        None if dispatch_failure(error).is_some() => String::from(organisation_refusal_text()),
        None => without_model_directives(&text),
    };
    (!reason.is_empty() && reason != text).then_some(reason)
}

pub const fn refusal_source_wire(source: RefusalSource) -> &'static str {
    match source {
        RefusalSource::Organisation => "organisation",
        RefusalSource::Agent => "agent",
        RefusalSource::BuiltIn => "built_in",
    }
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
        if let Some(block) = organisation_block_of(error) {
            object.insert(
                String::from("refusalClass"),
                serde_json::json!(block.class.as_str()),
            );
        }
        if let Some((source, detail)) = refusal_of(error) {
            object.insert(
                String::from("refusalSource"),
                serde_json::json!(refusal_source_wire(source)),
            );
            if let Some(detail) = detail {
                object.insert(String::from("policyDetail"), serde_json::json!(detail));
            }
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
