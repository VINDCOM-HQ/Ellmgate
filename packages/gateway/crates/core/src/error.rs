use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use thiserror::Error;

pub type Result<T> = std::result::Result<T, GatewayError>;

pub const BEARER_CHALLENGE: &str = "Bearer realm=\"ellmgate\"";
pub const INVALID_TOKEN_CHALLENGE: &str = "Bearer realm=\"ellmgate\", error=\"invalid_token\"";
pub const DEPENDENCY_RETRY_AFTER_SECONDS: u64 = 5;
pub const RATE_LIMIT_RETRY_AFTER_SECONDS: u64 = 60;
pub const BUDGET_RETRY_AFTER_SECONDS: u64 = 3_600;
pub use crate::quota::QUOTA_RETRY_AFTER_UNKNOWN_SECONDS;

pub const CONTEXT_OVERFLOW_MESSAGE: &str =
    "This conversation is too long for the selected model. Compact it or start a new session.";
pub const CONTEXT_OVERFLOW_CODE: &str = "context_length_exceeded";

pub const INVALID_REQUEST_MESSAGE: &str = "The request is not valid";
pub const PROVIDER_TIMEOUT_MESSAGE: &str =
    "The AI provider did not respond in time. Please try again, or choose a different model.";
pub const PROVIDER_TIMEOUT_CODE: &str = "provider_timeout";
pub const PROVIDER_UNAVAILABLE_CODE: &str = "provider_unavailable";
pub const PROVIDER_RATE_LIMITED_CODE: &str = "provider_rate_limited";
pub const TOKEN_EXPIRED_CODE: &str = "token_expired";
pub const TOKEN_UNTRUSTED_CODE: &str = "token_untrusted";
pub const TOKEN_LIFETIME_EXCEEDED_CODE: &str = "token_lifetime_exceeded";
pub const DPOP_INVALID_TOKEN_CODE: &str = "invalid_token";
pub const DPOP_INVALID_PROOF_CODE: &str = "invalid_dpop_proof";
pub const DPOP_SIGNING_ALGORITHMS: &str = "ES256 EdDSA";
pub const DEVICE_PROOF_INVALID_CODE: &str = "device_proof_invalid";
pub const SESSION_EXPIRED_CODE: &str = "session_expired";
pub const SESSION_EXPIRED_MESSAGE: &str = "Your session has expired. Sign in again to continue.";
pub const SESSION_EXPIRED_REASON_ABSOLUTE: &str = "absolute";
pub const REAUTHENTICATION_REQUIRED_CODE: &str = "reauthentication_required";
pub const REAUTHENTICATION_REQUIRED_MESSAGE: &str =
    "Sign in again so your organisation's session limits can be applied.";

pub const MODEL_NOT_AVAILABLE_MESSAGE: &str =
    "The requested model is not available. Choose one of the models listed for your account.";
pub const MODEL_NOT_AVAILABLE_CODE: &str = "model_not_available";
pub const MODEL_NOT_AVAILABLE_PARAM: &str = "model";

pub const PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE: &str = "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts.";
pub const PROMPT_TOO_LARGE_FOR_POLICY_CODE: &str = "prompt_too_large_for_policy";

pub const LICENSE_REQUIRED_CODE: &str = "license_required";
pub const EDITION_REQUIREMENT: &str = "edition";
pub const FEATURE_REQUIREMENT: &str = "feature";
pub const LICENSE_FEATURE_REQUIRED_MESSAGE: &str = "This feature needs an Enterprise licence that includes it. Ask an administrator to update the licence.";

pub const ENTERPRISE_EDITION_REQUIRED_MESSAGE: &str =
    "This capability requires the Enterprise edition.";

pub const ATTACHMENTS_DISABLED_CODE: &str = "attachments_disabled";

pub const TOOL_NOT_ALLOWED_CODE: &str = "tool_not_allowed";
pub const TOOL_NOT_ALLOWED_MESSAGE: &str =
    "This integration key is not allowed to use one or more of the tools in this request.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenRejection {
    Expired,
    Untrusted,
    SessionExpired,
    ReauthenticationRequired,
    LifetimeExceeded,
    DpopBindingInvalid,
    DpopProofInvalid,
    DeviceProofInvalid,
}

impl TokenRejection {
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Expired => TOKEN_EXPIRED_CODE,
            Self::Untrusted => TOKEN_UNTRUSTED_CODE,
            Self::SessionExpired => SESSION_EXPIRED_CODE,
            Self::ReauthenticationRequired => REAUTHENTICATION_REQUIRED_CODE,
            Self::LifetimeExceeded => TOKEN_LIFETIME_EXCEEDED_CODE,
            Self::DpopBindingInvalid => DPOP_INVALID_TOKEN_CODE,
            Self::DpopProofInvalid => DPOP_INVALID_PROOF_CODE,
            Self::DeviceProofInvalid => DEVICE_PROOF_INVALID_CODE,
        }
    }

    #[must_use]
    pub fn dpop_challenge(self) -> Option<String> {
        match self {
            Self::DpopBindingInvalid | Self::DpopProofInvalid => Some(format!(
                r#"DPoP error="{}", algs="{DPOP_SIGNING_ALGORITHMS}""#,
                self.code()
            )),
            _ => None,
        }
    }

    #[must_use]
    pub fn challenge(self) -> String {
        match self {
            Self::DeviceProofInvalid => BEARER_CHALLENGE.to_string(),
            other => other
                .dpop_challenge()
                .unwrap_or_else(|| INVALID_TOKEN_CHALLENGE.to_string()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BadRequestInfo {
    pub detail: String,
    pub param: Option<String>,
}

impl BadRequestInfo {
    #[must_use]
    pub fn new(detail: impl Into<String>) -> Self {
        Self {
            detail: detail.into(),
            param: None,
        }
    }

    #[must_use]
    pub fn with_param(detail: impl Into<String>, param: impl Into<String>) -> Self {
        Self {
            detail: detail.into(),
            param: Some(param.into()),
        }
    }
}

impl From<String> for BadRequestInfo {
    fn from(detail: String) -> Self {
        Self::new(detail)
    }
}

impl From<&str> for BadRequestInfo {
    fn from(detail: &str) -> Self {
        Self::new(detail)
    }
}

#[derive(Debug, Error)]
pub enum GatewayError {
    #[error("unauthenticated")]
    Unauthenticated,

    #[error("unauthenticated")]
    TokenRejected(TokenRejection),

    #[error("not found")]
    NotFound,

    #[error("invalid request")]
    BadRequest(BadRequestInfo),

    #[error("budget exceeded")]
    BudgetExceeded,

    #[error("rate limited")]
    RateLimited,

    #[error("provider rate limited")]
    ProviderRateLimited(Option<std::time::Duration>),

    #[error("forbidden")]
    Forbidden(ForbiddenReason),

    #[error("not supported")]
    NotSupported,

    #[error("internal error")]
    Internal(#[from] anyhow::Error),

    #[error("database error")]
    Db(#[from] sqlx::Error),

    #[error("admin console unavailable")]
    AdminConsoleUnavailable,

    #[error("mcp authorization required")]
    McpAuthorizationRequired,

    #[error("mcp server unavailable")]
    McpServerUnavailable,

    #[error("identity service unavailable")]
    IdentityResolutionUnavailable,

    #[error("network error, please try again later")]
    ProviderUnavailable,

    #[error("{}", PROVIDER_TIMEOUT_MESSAGE)]
    ProviderTimeout,

    #[error("service at capacity")]
    ServiceUnavailable,

    #[error("provider rejected")]
    ProviderRejected,

    #[error("{}", CONTEXT_OVERFLOW_MESSAGE)]
    ContextWindowExceeded,

    #[error("{}", MODEL_NOT_AVAILABLE_MESSAGE)]
    ModelNotAvailable,

    #[error("{}", PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE)]
    PromptTooLargeForPolicy,

    #[error("device check refused")]
    DeviceRefused(crate::device_refusal::DeviceRefusal),

    #[error("{}", .0.message())]
    Refused(crate::service_refusal::ServiceRefusal),
}

#[derive(Debug, Clone)]
pub enum ForbiddenReason {
    License,
    ContentPolicy,
    Quota(crate::quota::QuotaDenial),
    AccountSuspended,
    UserDisabled,
    TenantDisabled,
    Persona,
    McpToolDenied,
    McpDefinitionDrift,
    McpGateRequired,
    ToolNotAllowed,
    AttachmentsDisabled,
    CredentialRequired,
    IpNotAllowed,
    MandatoryRetrievalUnavailable,
    WebAccessDenied(crate::web_denial::WebDenial),
    SessionExportsDisabled,
    BotScope,
    EnterpriseEditionRequired,
    LicenseFeatureRequired(&'static str),
    ToolPolicyBlocked,
}

pub const TOOL_POLICY_BLOCKED_CODE: &str = "policy_blocked";
pub const TOOL_POLICY_BLOCKED_MESSAGE: &str = "Blocked by your organisation's policy.";

impl ForbiddenReason {
    pub fn client_message(&self) -> std::borrow::Cow<'_, str> {
        std::borrow::Cow::Borrowed(self.fixed_message())
    }

    const fn fixed_message(&self) -> &'static str {
        match self {
            Self::License => {
                "deployment not activated: an administrator must activate a Community or Enterprise licence in the Admin Console"
            }
            Self::ContentPolicy => "prompt blocked by policy",
            Self::Quota(_) => crate::quota::QUOTA_EXCEEDED_MESSAGE,
            Self::AccountSuspended => crate::quota::ACCOUNT_SUSPENDED_MESSAGE,
            Self::UserDisabled => "account disabled",
            Self::TenantDisabled => "tenant disabled",
            Self::Persona => "persona not available",
            Self::McpToolDenied => "this MCP tool is not available to you",
            Self::McpDefinitionDrift => {
                "this MCP tool changed since it was approved and is blocked pending review"
            }
            Self::McpGateRequired => {
                "this MCP server requires an interactive approval that the caller did not claim"
            }
            Self::ToolNotAllowed => TOOL_NOT_ALLOWED_MESSAGE,
            Self::AttachmentsDisabled => "attachments disabled for this tenant",
            Self::CredentialRequired => "provider requires authentication",
            Self::IpNotAllowed => "forbidden",
            Self::MandatoryRetrievalUnavailable => {
                "organizational memory is unavailable for this turn"
            }
            Self::WebAccessDenied(_) => {
                "This organisation's web access policy does not permit an address in this tool call. Do not try to reach it another way."
            }
            Self::SessionExportsDisabled => "session sharing is disabled by your administrator",
            Self::BotScope => "this operation is not available to bots",
            Self::EnterpriseEditionRequired => ENTERPRISE_EDITION_REQUIRED_MESSAGE,
            Self::LicenseFeatureRequired(_) => LICENSE_FEATURE_REQUIRED_MESSAGE,
            Self::ToolPolicyBlocked => TOOL_POLICY_BLOCKED_MESSAGE,
        }
    }
}

impl GatewayError {
    #[must_use]
    pub const fn status(&self) -> StatusCode {
        match self {
            Self::Unauthenticated | Self::TokenRejected(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden(ForbiddenReason::Quota(_)) => StatusCode::TOO_MANY_REQUESTS,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::PromptTooLargeForPolicy => StatusCode::PAYLOAD_TOO_LARGE,
            Self::BudgetExceeded | Self::RateLimited | Self::ProviderRateLimited(_) => {
                StatusCode::TOO_MANY_REQUESTS
            }
            Self::Forbidden(ForbiddenReason::ContentPolicy) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::NotSupported => StatusCode::NOT_IMPLEMENTED,
            Self::Internal(_) | Self::Db(_) => StatusCode::INTERNAL_SERVER_ERROR,
            Self::AdminConsoleUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            Self::McpAuthorizationRequired => StatusCode::FORBIDDEN,
            Self::McpServerUnavailable => StatusCode::BAD_GATEWAY,
            Self::IdentityResolutionUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            Self::ProviderUnavailable => StatusCode::BAD_GATEWAY,
            Self::ProviderTimeout => StatusCode::GATEWAY_TIMEOUT,
            Self::ServiceUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            Self::ProviderRejected => StatusCode::BAD_GATEWAY,
            Self::ContextWindowExceeded | Self::ModelNotAvailable => StatusCode::BAD_REQUEST,
            Self::DeviceRefused(refusal) => refusal.status(),
            Self::Refused(refusal) => refusal.status(),
        }
    }

    #[must_use]
    pub fn client_message(&self) -> std::borrow::Cow<'_, str> {
        match self {
            Self::Forbidden(reason) => reason.client_message(),
            other => std::borrow::Cow::Borrowed(other.fixed_client_message()),
        }
    }

    const fn fixed_client_message(&self) -> &'static str {
        match self {
            Self::TokenRejected(TokenRejection::SessionExpired) => SESSION_EXPIRED_MESSAGE,
            Self::TokenRejected(TokenRejection::ReauthenticationRequired) => {
                REAUTHENTICATION_REQUIRED_MESSAGE
            }
            Self::Unauthenticated | Self::TokenRejected(_) => "unauthenticated",
            Self::NotFound => "not found",
            Self::BadRequest(_) => INVALID_REQUEST_MESSAGE,
            Self::RateLimited => "too many requests",
            Self::ProviderRateLimited(_) => {
                "the upstream AI provider is rate limiting requests, please retry"
            }
            Self::BudgetExceeded => "configured budget exceeded",
            Self::Forbidden(reason) => reason.fixed_message(),
            Self::NotSupported => "not supported",
            Self::Internal(_) | Self::Db(_) => "internal error",
            Self::AdminConsoleUnavailable => "admin console unavailable",
            Self::McpAuthorizationRequired => {
                "the MCP server requires authorisation before this tool can run"
            }
            Self::McpServerUnavailable => "the MCP server could not be reached",
            Self::IdentityResolutionUnavailable => "identity service unavailable, please retry",
            Self::ProviderUnavailable => {
                "the upstream AI provider is temporarily unavailable, please retry"
            }
            Self::ProviderTimeout => PROVIDER_TIMEOUT_MESSAGE,
            Self::ServiceUnavailable => "service at capacity, retry shortly",
            Self::ProviderRejected => "the upstream AI provider rejected the request",
            Self::ContextWindowExceeded => CONTEXT_OVERFLOW_MESSAGE,
            Self::ModelNotAvailable => MODEL_NOT_AVAILABLE_MESSAGE,
            Self::PromptTooLargeForPolicy => PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE,
            Self::DeviceRefused(refusal) => refusal.message(),
            Self::Refused(refusal) => refusal.message(),
        }
    }

    #[must_use]
    pub fn openai_error_type(&self) -> &'static str {
        match self {
            Self::Unauthenticated | Self::TokenRejected(_) => "invalid_request_error",
            Self::NotFound => "invalid_request_error",
            Self::BadRequest(_) => "invalid_request_error",
            Self::RateLimited | Self::ProviderRateLimited(_) => "rate_limit_error",
            Self::BudgetExceeded => "insufficient_quota",
            Self::Forbidden(ForbiddenReason::Quota(_)) => crate::quota::QUOTA_EXCEEDED_TYPE,
            Self::Forbidden(ForbiddenReason::AccountSuspended) => {
                crate::quota::ACCOUNT_SUSPENDED_TYPE
            }
            Self::Forbidden(_) => "invalid_request_error",
            Self::NotSupported => "invalid_request_error",
            Self::Internal(_) | Self::Db(_) => "api_error",
            Self::AdminConsoleUnavailable => "api_error",
            Self::McpAuthorizationRequired => "invalid_request_error",
            Self::McpServerUnavailable => "api_error",
            Self::IdentityResolutionUnavailable => "api_error",
            Self::ProviderUnavailable | Self::ProviderTimeout => "api_error",
            Self::ServiceUnavailable => "api_error",
            Self::ProviderRejected => "api_error",
            Self::ContextWindowExceeded
            | Self::ModelNotAvailable
            | Self::PromptTooLargeForPolicy => "invalid_request_error",
            Self::DeviceRefused(crate::device_refusal::DeviceRefusal::CheckUnavailable) => {
                "api_error"
            }
            Self::DeviceRefused(_) => "invalid_request_error",
            Self::Refused(refusal) if refusal.status().is_server_error() => "api_error",
            Self::Refused(_) => "invalid_request_error",
        }
    }

    #[must_use]
    pub fn openai_error_code(&self) -> Option<&'static str> {
        match self {
            Self::Unauthenticated => None,
            Self::TokenRejected(reason) => Some(reason.code()),
            Self::NotFound => None,
            Self::BadRequest(_) => None,
            Self::RateLimited | Self::ProviderRateLimited(_) => Some("rate_limit_exceeded"),
            Self::BudgetExceeded => Some("budget_exceeded"),
            Self::Forbidden(ForbiddenReason::Quota(_)) => Some(crate::quota::QUOTA_EXCEEDED_CODE),
            Self::Forbidden(ForbiddenReason::AccountSuspended) => {
                Some(crate::quota::ACCOUNT_SUSPENDED_CODE)
            }
            Self::Forbidden(
                ForbiddenReason::EnterpriseEditionRequired
                | ForbiddenReason::LicenseFeatureRequired(_),
            ) => Some(LICENSE_REQUIRED_CODE),
            Self::Forbidden(ForbiddenReason::ToolNotAllowed) => Some(TOOL_NOT_ALLOWED_CODE),
            Self::Forbidden(ForbiddenReason::AttachmentsDisabled) => {
                Some(ATTACHMENTS_DISABLED_CODE)
            }
            Self::Forbidden(_) => None,
            Self::NotSupported => Some("not_supported"),
            Self::Internal(_) | Self::Db(_) => None,
            Self::AdminConsoleUnavailable => None,
            Self::McpAuthorizationRequired => Some("mcp_authorization_required"),
            Self::McpServerUnavailable => Some("mcp_server_unavailable"),
            Self::IdentityResolutionUnavailable => Some("identity_resolution_unavailable"),
            Self::ProviderUnavailable => Some(PROVIDER_UNAVAILABLE_CODE),
            Self::ProviderTimeout => Some(PROVIDER_TIMEOUT_CODE),
            Self::ServiceUnavailable => Some("service_unavailable"),
            Self::ProviderRejected => Some("provider_rejected"),
            Self::ContextWindowExceeded => Some(CONTEXT_OVERFLOW_CODE),
            Self::ModelNotAvailable => Some(MODEL_NOT_AVAILABLE_CODE),
            Self::PromptTooLargeForPolicy => Some(PROMPT_TOO_LARGE_FOR_POLICY_CODE),
            Self::DeviceRefused(refusal) => Some(refusal.code()),
            Self::Refused(refusal) => Some(refusal.code()),
        }
    }

    #[must_use]
    pub fn openai_error_param(&self) -> Option<&str> {
        match self {
            Self::BadRequest(info) => info.param.as_deref(),
            Self::ModelNotAvailable => Some(MODEL_NOT_AVAILABLE_PARAM),
            _ => None,
        }
    }

    #[must_use]
    pub fn ellmgate_error_code(&self) -> Option<&'static str> {
        match self {
            Self::Forbidden(ForbiddenReason::MandatoryRetrievalUnavailable) => {
                Some("mandatory_retrieval_unavailable")
            }
            Self::Forbidden(ForbiddenReason::License) => Some(LICENSE_REQUIRED_CODE),
            Self::Forbidden(ForbiddenReason::Quota(_)) => Some(crate::quota::QUOTA_EXCEEDED_CODE),
            Self::Forbidden(ForbiddenReason::AccountSuspended) => {
                Some(crate::quota::ACCOUNT_SUSPENDED_CODE)
            }
            Self::Forbidden(ForbiddenReason::McpToolDenied) => Some("mcp_tool_denied"),
            Self::Forbidden(ForbiddenReason::McpDefinitionDrift) => Some("mcp_definition_drift"),
            Self::Forbidden(ForbiddenReason::McpGateRequired) => Some("mcp_gate_required"),
            Self::Forbidden(ForbiddenReason::ToolNotAllowed) => Some(TOOL_NOT_ALLOWED_CODE),
            Self::Forbidden(ForbiddenReason::AttachmentsDisabled) => {
                Some(ATTACHMENTS_DISABLED_CODE)
            }
            Self::Forbidden(ForbiddenReason::WebAccessDenied(_)) => Some("web_access_denied"),
            Self::Forbidden(ForbiddenReason::ToolPolicyBlocked) => Some(TOOL_POLICY_BLOCKED_CODE),
            Self::Forbidden(ForbiddenReason::SessionExportsDisabled) => {
                Some("session_exports_disabled")
            }
            Self::Forbidden(
                ForbiddenReason::EnterpriseEditionRequired
                | ForbiddenReason::LicenseFeatureRequired(_),
            ) => Some(LICENSE_REQUIRED_CODE),
            Self::McpAuthorizationRequired => Some("mcp_authorization_required"),
            Self::McpServerUnavailable => Some("mcp_server_unavailable"),
            Self::ProviderRejected => Some("provider_rejected"),
            Self::ProviderRateLimited(_) => Some(PROVIDER_RATE_LIMITED_CODE),
            Self::IdentityResolutionUnavailable => Some("identity_resolution_unavailable"),
            Self::ContextWindowExceeded => Some(CONTEXT_OVERFLOW_CODE),
            Self::ModelNotAvailable => Some(MODEL_NOT_AVAILABLE_CODE),
            Self::PromptTooLargeForPolicy => Some(PROMPT_TOO_LARGE_FOR_POLICY_CODE),
            Self::ProviderUnavailable => Some(PROVIDER_UNAVAILABLE_CODE),
            Self::ProviderTimeout => Some(PROVIDER_TIMEOUT_CODE),
            Self::TokenRejected(reason) => Some(reason.code()),
            Self::DeviceRefused(refusal) => Some(refusal.code()),
            Self::Refused(refusal) => Some(refusal.code()),
            _ => None,
        }
    }

    #[must_use]
    pub fn retry_after_seconds(&self) -> Option<u64> {
        let specific = match self {
            Self::ProviderRateLimited(Some(wait)) => {
                let millis = u64::try_from(wait.as_millis()).unwrap_or(u64::MAX);
                Some(millis.div_ceil(1_000).max(1))
            }
            Self::Refused(refusal) => refusal.retry_after_seconds(),
            Self::Forbidden(ForbiddenReason::Quota(denial)) => {
                Some(denial.retry_after_seconds(crate::clock::now()))
            }
            Self::RateLimited => Some(RATE_LIMIT_RETRY_AFTER_SECONDS),
            Self::BudgetExceeded => Some(BUDGET_RETRY_AFTER_SECONDS),
            _ => None,
        };
        specific.or_else(|| default_retry_after(self.status()))
    }

    #[must_use]
    pub fn challenge(&self) -> Option<String> {
        match self {
            Self::TokenRejected(reason) => Some(reason.challenge()),
            other if other.status() == StatusCode::UNAUTHORIZED => {
                Some(BEARER_CHALLENGE.to_string())
            }
            _ => None,
        }
    }

    #[must_use]
    pub fn openai_error_body(&self) -> OpenAiErrorEnvelope {
        openai_error_envelope(
            &self.client_message(),
            self.openai_error_type(),
            self.openai_error_param(),
            self.openai_error_code(),
        )
    }

    fn attach_retry_after(mut response: Response, seconds: Option<u64>) -> Response {
        if let Some(seconds) = seconds
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response
                .headers_mut()
                .insert(axum::http::header::RETRY_AFTER, value);
        }
        response
    }

    fn log_server_side(&self) {
        match self {
            Self::Internal(e) => tracing::error!(error = %e, "internal error"),
            Self::Db(e) => tracing::error!(error = %e, "db error"),
            Self::AdminConsoleUnavailable => tracing::warn!("admin console unavailable"),
            Self::McpAuthorizationRequired => {
                tracing::warn!("mcp authorization required for tool call")
            }
            Self::McpServerUnavailable => tracing::warn!("mcp server unavailable"),
            Self::IdentityResolutionUnavailable => {
                tracing::warn!("request rejected: user principal could not be resolved")
            }
            Self::ProviderUnavailable => tracing::warn!("upstream provider unavailable"),
            Self::ProviderTimeout => tracing::warn!("upstream provider did not respond in time"),
            Self::ProviderRateLimited(_) => tracing::warn!("upstream provider rate limited"),
            Self::ServiceUnavailable => tracing::warn!("request rejected: pod at stream capacity"),
            Self::Unauthenticated => tracing::warn!("request rejected: unauthenticated"),
            Self::TokenRejected(reason) => {
                tracing::warn!(reason = reason.code(), "request rejected: unauthenticated")
            }
            Self::BadRequest(info) => tracing::debug!(detail = %info.detail, "bad request"),
            Self::PromptTooLargeForPolicy => {
                tracing::warn!("request rejected: prompt too large for the content policy check")
            }
            Self::ProviderRejected => {
                tracing::warn!("upstream provider rejected gateway credentials")
            }
            Self::ContextWindowExceeded => {
                tracing::info!("request rejected: conversation exceeds the model context window")
            }
            Self::ModelNotAvailable => {
                tracing::info!("request rejected: requested model is not available to the caller")
            }
            Self::DeviceRefused(refusal) => {
                tracing::warn!(code = refusal.code(), "request rejected: device check")
            }
            _ => {}
        }
    }

    #[must_use]
    pub fn into_response_for(self, family: crate::error_family::ErrorFamily) -> Response {
        self.log_server_side();
        let retry_after = self.retry_after_seconds();
        let challenge = self.challenge();
        let response = match family {
            crate::error_family::ErrorFamily::House => {
                crate::error_house::house_response(&self.house_error())
            }
            crate::error_family::ErrorFamily::OpenAi => self.openai_response(),
        };
        Self::attach_challenge(Self::attach_retry_after(response, retry_after), challenge)
    }

    fn attach_challenge(mut response: Response, challenge: Option<String>) -> Response {
        if let Some(value) = challenge.and_then(|value| HeaderValue::from_str(&value).ok()) {
            response
                .headers_mut()
                .insert(axum::http::header::WWW_AUTHENTICATE, value);
        }
        response
    }
}

#[must_use]
pub fn default_retry_after(status: StatusCode) -> Option<u64> {
    (status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::SERVICE_UNAVAILABLE)
        .then_some(DEPENDENCY_RETRY_AFTER_SECONDS)
}

#[must_use]
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OpenAiErrorObject {
    pub message: String,
    #[serde(rename = "type")]
    pub error_type: String,
    pub param: Option<String>,
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OpenAiErrorEnvelope {
    pub error: OpenAiErrorObject,
}

#[must_use]
pub fn openai_error_envelope(
    message: &str,
    error_type: &str,
    param: Option<&str>,
    code: Option<&str>,
) -> OpenAiErrorEnvelope {
    OpenAiErrorEnvelope {
        error: OpenAiErrorObject {
            message: message.to_string(),
            error_type: error_type.to_string(),
            param: param.map(str::to_string),
            code: code.map(str::to_string),
        },
    }
}

impl IntoResponse for GatewayError {
    fn into_response(self) -> Response {
        self.into_response_for(crate::error_family::ErrorFamily::House)
    }
}

pub fn gateway_response<T: IntoResponse>(
    result: Result<T>,
    family: crate::error_family::ErrorFamily,
) -> Response {
    match result {
        Ok(value) => value.into_response(),
        Err(err) => err.into_response_for(family),
    }
}

#[cfg(test)]
#[path = "error_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "error_status_tests.rs"]
mod status_tests;
