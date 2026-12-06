use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TurnFailureCode {
    ProviderRejected,
    ProviderUnauthorized,
    ProviderRateLimited,
    ProviderUnavailable,
    ProviderTimeout,
    ProviderNotConfigured,
    ProviderCredentialRequired,
    UpstreamFailed,
    ContextLengthExceeded,
    ModelNotAvailable,
    PromptTooLargeForPolicy,
    ContentPolicyBlocked,
    DlpBlocked,
    DlpReplyWithheld,
    AttachmentRefused,
    QuotaExceeded,
    BudgetExceeded,
    RateLimited,
    AccountSuspended,
    LicenseRequired,
    Forbidden,
    DeviceRefused,
    MandatoryRetrievalUnavailable,
    ToolDenied,
    ToolNotAllowed,
    AdvisorBlocked,
    AdvisorUnavailable,
    McpAuthorizationRequired,
    McpServerUnavailable,
    McpToolTimeout,
    ApprovalRequired,
    ConsoleUnavailable,
    AccountingUnavailable,
    Unauthorized,
    TurnFailed,
}

impl TurnFailureCode {
    pub const ALL: [Self; 35] = [
        Self::ProviderRejected,
        Self::ProviderUnauthorized,
        Self::ProviderRateLimited,
        Self::ProviderUnavailable,
        Self::ProviderTimeout,
        Self::ProviderNotConfigured,
        Self::ProviderCredentialRequired,
        Self::UpstreamFailed,
        Self::ContextLengthExceeded,
        Self::ModelNotAvailable,
        Self::PromptTooLargeForPolicy,
        Self::ContentPolicyBlocked,
        Self::DlpBlocked,
        Self::DlpReplyWithheld,
        Self::AttachmentRefused,
        Self::QuotaExceeded,
        Self::BudgetExceeded,
        Self::RateLimited,
        Self::AccountSuspended,
        Self::LicenseRequired,
        Self::Forbidden,
        Self::DeviceRefused,
        Self::MandatoryRetrievalUnavailable,
        Self::ToolDenied,
        Self::ToolNotAllowed,
        Self::AdvisorBlocked,
        Self::AdvisorUnavailable,
        Self::McpAuthorizationRequired,
        Self::McpServerUnavailable,
        Self::McpToolTimeout,
        Self::ApprovalRequired,
        Self::ConsoleUnavailable,
        Self::AccountingUnavailable,
        Self::Unauthorized,
        Self::TurnFailed,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ProviderRejected => "provider_rejected",
            Self::ProviderUnauthorized => "provider_unauthorized",
            Self::ProviderRateLimited => "provider_rate_limited",
            Self::ProviderUnavailable => "provider_unavailable",
            Self::ProviderTimeout => "provider_timeout",
            Self::ProviderNotConfigured => "provider_not_configured",
            Self::ProviderCredentialRequired => "provider_credential_required",
            Self::UpstreamFailed => "upstream_failed",
            Self::ContextLengthExceeded => "context_length_exceeded",
            Self::ModelNotAvailable => "model_not_available",
            Self::PromptTooLargeForPolicy => "prompt_too_large_for_policy",
            Self::ContentPolicyBlocked => "content_policy_blocked",
            Self::DlpBlocked => "dlp_blocked",
            Self::DlpReplyWithheld => "dlp_reply_withheld",
            Self::AttachmentRefused => "attachment_refused",
            Self::QuotaExceeded => "quota_exceeded",
            Self::BudgetExceeded => "budget_exceeded",
            Self::RateLimited => "rate_limited",
            Self::AccountSuspended => "account_suspended",
            Self::LicenseRequired => "license_required",
            Self::Forbidden => "forbidden",
            Self::DeviceRefused => "device_refused",
            Self::MandatoryRetrievalUnavailable => "mandatory_retrieval_unavailable",
            Self::ToolDenied => "tool_denied",
            Self::ToolNotAllowed => "tool_not_allowed",
            Self::AdvisorBlocked => "advisor_blocked",
            Self::AdvisorUnavailable => "advisor_unavailable",
            Self::McpAuthorizationRequired => "mcp_authorization_required",
            Self::McpServerUnavailable => "mcp_server_unavailable",
            Self::McpToolTimeout => "mcp_tool_timeout",
            Self::ApprovalRequired => "approval_required",
            Self::ConsoleUnavailable => "console_unavailable",
            Self::AccountingUnavailable => "accounting_unavailable",
            Self::Unauthorized => "unauthorized",
            Self::TurnFailed => "turn_failed",
        }
    }

    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::ProviderRejected => {
                "The model provider rejected this request. If it includes an attachment, the model may not accept that file type."
            }
            Self::ProviderUnauthorized => {
                "The AI provider did not accept the configured credential."
            }
            Self::ProviderRateLimited => {
                "The AI provider is limiting requests. Please try again shortly."
            }
            Self::ProviderUnavailable => {
                "The AI provider is temporarily unavailable. Please try again shortly."
            }
            Self::ProviderTimeout => {
                "The AI provider did not respond in time. Please try again, or choose a different model."
            }
            Self::ProviderNotConfigured => {
                "The model provider is not available. Contact your administrator."
            }
            Self::ProviderCredentialRequired => {
                "This provider has no API key yet. Ask your administrator to set one up in the admin console."
            }
            Self::UpstreamFailed => "The AI provider reported a failure. Please try again.",
            Self::ContextLengthExceeded => {
                "This conversation is too long for the selected model. Compact it or start a new session."
            }
            Self::ModelNotAvailable => {
                "The requested model is not available. Choose one of the models listed for your account."
            }
            Self::PromptTooLargeForPolicy => {
                "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts."
            }
            Self::ContentPolicyBlocked => "Your organisation's content policy blocked this prompt.",
            Self::DlpBlocked => "Your organisation's data protection policy blocked this turn.",
            Self::DlpReplyWithheld => {
                "Your organisation's data protection policy withheld this reply because it contained protected information."
            }
            Self::AttachmentRefused => "An attachment was not accepted.",
            Self::QuotaExceeded => "Usage limit reached",
            Self::BudgetExceeded => "The budget for this period has been reached.",
            Self::RateLimited => "Too many requests. Please try again shortly.",
            Self::AccountSuspended => "Your account has been suspended by your organisation.",
            Self::LicenseRequired => "This feature needs a licence that includes it.",
            Self::Forbidden => "This request is not allowed.",
            Self::DeviceRefused => "The gateway did not accept this device.",
            Self::MandatoryRetrievalUnavailable => {
                "Organizational memory is unavailable for this turn."
            }
            Self::ToolDenied => "A tool this turn needed is not allowed.",
            Self::ToolNotAllowed => {
                "This integration key is not allowed to use one or more of the tools in this request."
            }
            Self::AdvisorBlocked => {
                "The safety advisor blocked a tool call in this reply, so the request was not completed."
            }
            Self::AdvisorUnavailable => {
                "The safety advisor could not review a tool call in this reply, so the request was not completed. Try again shortly."
            }
            Self::McpAuthorizationRequired => {
                "An MCP server needs you to sign in before it can be used."
            }
            Self::McpServerUnavailable => "An MCP server this turn needed is unavailable.",
            Self::McpToolTimeout => {
                "An MCP tool did not answer within the time its server allows. Please try again."
            }
            Self::ApprovalRequired => {
                "This tool needs approval, and only a client that can ask you can give it. Run this request in the WebUI or an Ellmgate app."
            }
            Self::ConsoleUnavailable => {
                "The admin console is unavailable. Please try again shortly."
            }
            Self::AccountingUnavailable => "usage accounting unavailable",
            Self::Unauthorized => "Your session has expired. Sign in again to continue.",
            Self::TurnFailed => "The turn failed. Please try again.",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SubagentFailureCode {
    InvalidArguments,
    SubagentFailed,
    ConsoleUnavailable,
}

impl SubagentFailureCode {
    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::InvalidArguments => "Sub-agent task failed: the task arguments are not valid",
            Self::SubagentFailed => "Sub-agent task failed",
            Self::ConsoleUnavailable => "Sub-agent task failed: the admin console is unavailable",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TaskArgumentField {
    Description,
    SubagentType,
    Prompt,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_turn_failure_code_serialises_to_its_name() {
        for code in TurnFailureCode::ALL {
            let wire = serde_json::to_value(code).expect("serialise");
            assert_eq!(wire, serde_json::Value::String(code.as_str().to_string()));
            let back: TurnFailureCode = serde_json::from_value(wire).expect("deserialise");
            assert_eq!(back, code);
            assert!(!code.message().is_empty());
        }
    }

    #[test]
    fn policy_refusals_in_a_stream_keep_their_own_codes() {
        for (code, name) in [
            (TurnFailureCode::DlpBlocked, "dlp_blocked"),
            (TurnFailureCode::DlpReplyWithheld, "dlp_reply_withheld"),
            (TurnFailureCode::AdvisorBlocked, "advisor_blocked"),
            (TurnFailureCode::AdvisorUnavailable, "advisor_unavailable"),
            (TurnFailureCode::ToolNotAllowed, "tool_not_allowed"),
            (TurnFailureCode::McpToolTimeout, "mcp_tool_timeout"),
        ] {
            assert_eq!(code.as_str(), name);
            assert!(TurnFailureCode::ALL.contains(&code));
            let parsed: TurnFailureCode =
                serde_json::from_str(&format!("\"{name}\"")).expect("a known code");
            assert_eq!(parsed, code);
        }
    }

    #[test]
    fn an_unknown_code_is_refused() {
        assert!(serde_json::from_str::<TurnFailureCode>("\"provider_error: boom\"").is_err());
    }
}
