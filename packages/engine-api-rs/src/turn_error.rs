use serde::{Deserialize, Serialize};

use crate::event_data::UsageBlockedReason;
use crate::timestamp::Timestamp;

macro_rules! turn_error_codes {
    ($($variant:ident => $name:literal),+ $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum TurnErrorCode {
            $(#[serde(rename = $name)] $variant,)+
        }

        impl TurnErrorCode {
            pub const ALL: &'static [Self] = &[$(Self::$variant,)+];

            #[must_use]
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $name,)+
                }
            }

            #[must_use]
            pub fn parse(value: &str) -> Option<Self> {
                match value {
                    $($name => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

turn_error_codes! {
    SessionExpired => "session_expired",
    ProviderAuthFailed => "provider_auth_failed",
    SignInUntrusted => "sign_in_untrusted",
    SignInRequired => "sign_in_required",
    DeviceProofInvalid => "device_proof_invalid",
    DeviceRefused => "device_refused",
    Cancelled => "cancelled",
    OutputLimitReached => "output_limit_reached",
    UpstreamError => "upstream_error",
    ModelNotAvailable => "model_not_available",
    AgentNotAvailable => "agent_not_available",
    EffortNotPermitted => "effort_not_permitted",
    ConfigPending => "config_pending",
    ConfigOfflineExpired => "config_offline_expired",
    DeviceKeyUnavailable => "device_key_unavailable",
    QuotaExceeded => "quota_exceeded",
    BudgetExceeded => "budget_exceeded",
    RateLimited => "rate_limited",
    AccountSuspended => "account_suspended",
    UserDisabled => "user_disabled",
    LicenseBlocked => "license_blocked",
    LicenseRequired => "license_required",
    Forbidden => "forbidden",
    ContextLengthExceeded => "context_length_exceeded",
    PromptTooLargeForPolicy => "prompt_too_large_for_policy",
    ContentPolicyBlocked => "content_policy_blocked",
    DlpBlocked => "dlp_blocked",
    MandatoryRetrievalUnavailable => "mandatory_retrieval_unavailable",
    ProviderRejected => "provider_rejected",
    ProviderUnauthorized => "provider_unauthorized",
    ProviderRateLimited => "provider_rate_limited",
    ProviderUnavailable => "provider_unavailable",
    ProviderTimeout => "provider_timeout",
    ProviderNotConfigured => "provider_not_configured",
    ProviderCredentialRequired => "provider_credential_required",
    AttachmentRefused => "attachment_refused",
    ToolDenied => "tool_denied",
    ToolNotAllowed => "tool_not_allowed",
    AdvisorBlocked => "advisor_blocked",
    AdvisorUnavailable => "advisor_unavailable",
    McpAuthorizationRequired => "mcp_authorization_required",
    McpServerUnavailable => "mcp_server_unavailable",
    McpToolTimeout => "mcp_tool_timeout",
    ConsoleUnavailable => "console_unavailable",
    AccountingUnavailable => "accounting_unavailable",
    GatewayNoResponse => "gateway_no_response",
    GatewayStalled => "gateway_stalled",
    GatewayUnreachable => "gateway_unreachable",
    GatewayTruncated => "gateway_truncated",
    GatewayProtocol => "gateway_protocol",
    TurnFailed => "turn_failed",
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceKeyUnavailableReason {
    HelperSignatureRejected,
    HelperNotFound,
    HelperUntrusted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnQuotaLimitKind {
    Tokens,
    Cost,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TurnQuotaLimit {
    pub name: Option<String>,
    pub kind: TurnQuotaLimitKind,
    pub blocked_until: Option<Timestamp>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaErrorDetails {
    pub limit: TurnQuotaLimit,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_seconds: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderErrorDetails {
    pub provider_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpstreamErrorDetails {
    pub upstream_status: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceKeyErrorDetails {
    pub reason: DeviceKeyUnavailableReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LicenseBlockDetails {
    pub reason: UsageBlockedReason,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TurnErrorDetails {
    Refusal(crate::message::TurnRefusalDetails),
    Quota(QuotaErrorDetails),
    Provider(ProviderErrorDetails),
    Upstream(UpstreamErrorDetails),
    DeviceKey(DeviceKeyErrorDetails),
    License(LicenseBlockDetails),
}
