use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse, generic_code};
use serde_json::{Map, Value};

use crate::error::{ForbiddenReason, GatewayError};

impl ForbiddenReason {
    const fn house_code(&self) -> &'static str {
        match self {
            Self::License => crate::error::LICENSE_REQUIRED_CODE,
            Self::ContentPolicy => "content_policy_blocked",
            Self::Quota(_) => crate::quota::QUOTA_EXCEEDED_CODE,
            Self::AccountSuspended => crate::quota::ACCOUNT_SUSPENDED_CODE,
            Self::UserDisabled => "user_disabled",
            Self::TenantDisabled => "tenant_disabled",
            Self::Persona => "persona_not_available",
            Self::McpToolDenied => "mcp_tool_denied",
            Self::McpDefinitionDrift => "mcp_definition_drift",
            Self::McpGateRequired => "mcp_gate_required",
            Self::ToolNotAllowed => crate::error::TOOL_NOT_ALLOWED_CODE,
            Self::AttachmentsDisabled => crate::error::ATTACHMENTS_DISABLED_CODE,
            Self::CredentialRequired => "provider_credential_required",
            Self::IpNotAllowed => "ip_not_allowed",
            Self::MandatoryRetrievalUnavailable => "mandatory_retrieval_unavailable",
            Self::WebAccessDenied(_) => "web_access_denied",
            Self::SessionExportsDisabled => "session_exports_disabled",
            Self::BotScope => "bot_scope_denied",
            Self::ToolPolicyBlocked => crate::error::TOOL_POLICY_BLOCKED_CODE,
            Self::EnterpriseEditionRequired | Self::LicenseFeatureRequired(_) => {
                crate::error::LICENSE_REQUIRED_CODE
            }
        }
    }
}

const MAX_ISSUE_CHARS: usize = 200;

fn capped(text: &str) -> String {
    text.chars().take(MAX_ISSUE_CHARS).collect()
}

fn issue_value(info: &crate::error::BadRequestInfo) -> Value {
    let mut issue = Map::new();
    issue.insert(
        String::from("path"),
        Value::String(capped(info.param.as_deref().unwrap_or_default())),
    );
    issue.insert(String::from("message"), Value::String(capped(&info.detail)));
    Value::Object(issue)
}

impl GatewayError {
    #[must_use]
    pub fn house_code(&self) -> &'static str {
        match self {
            Self::Forbidden(reason) => reason.house_code(),
            Self::Unauthenticated => "unauthorized",
            Self::TokenRejected(reason) => reason.code(),
            Self::NotFound => "not_found",
            Self::BadRequest(_) => "invalid_request",
            Self::BudgetExceeded => "budget_exceeded",
            Self::RateLimited => "rate_limited",
            Self::NotSupported => "not_supported",
            Self::Internal(_) | Self::Db(_) => "internal_error",
            Self::AdminConsoleUnavailable => "console_unavailable",
            Self::ServiceUnavailable => "service_unavailable",
            other => other
                .ellmgate_error_code()
                .unwrap_or_else(|| generic_code(other.status().as_u16())),
        }
    }

    fn house_details(&self) -> Option<Map<String, Value>> {
        match self {
            Self::BadRequest(info) => Some(Map::from_iter([(
                String::from("issues"),
                Value::Array(vec![issue_value(info)]),
            )])),
            Self::Forbidden(ForbiddenReason::WebAccessDenied(denial)) => Some(denial.details()),
            Self::Forbidden(ForbiddenReason::Quota(denial)) => Some(Map::from_iter([(
                String::from("limit"),
                denial.limit_json(),
            )])),
            Self::Forbidden(ForbiddenReason::EnterpriseEditionRequired) => {
                Some(Map::from_iter([(
                    String::from("requirement"),
                    Value::String(String::from(crate::error::EDITION_REQUIREMENT)),
                )]))
            }
            Self::Forbidden(ForbiddenReason::LicenseFeatureRequired(feature)) => {
                Some(Map::from_iter([
                    (
                        String::from("requirement"),
                        Value::String(String::from(crate::error::FEATURE_REQUIREMENT)),
                    ),
                    (
                        String::from("feature"),
                        Value::String(String::from(*feature)),
                    ),
                ]))
            }
            Self::TokenRejected(crate::error::TokenRejection::SessionExpired) => {
                Some(Map::from_iter([(
                    String::from("reason"),
                    Value::String(String::from(crate::error::SESSION_EXPIRED_REASON_ABSOLUTE)),
                )]))
            }
            _ => None,
        }
    }

    #[must_use]
    pub fn house_error(&self) -> ErrorResponse {
        let error = ErrorResponse::new(
            self.house_code(),
            self.client_message().into_owned(),
            self.status().as_u16(),
        );
        let error = match self.house_details() {
            Some(details) => error.with_details(details),
            None => error,
        };
        match self.retry_after_seconds() {
            Some(seconds) => error.with_retry_after(seconds),
            None => error,
        }
    }
}

#[must_use]
pub fn house_response(error: &ErrorResponse) -> Response {
    let status = StatusCode::from_u16(error.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut response = (
        status,
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        error.to_json_bytes(),
    )
        .into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(code) = HeaderValue::from_str(error.code()) {
        headers.insert(HeaderName::from_static(ERROR_CODE_HEADER), code);
    }
    if let Some(seconds) = error.error.retry_after_seconds {
        headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    }
    response
}

#[must_use]
pub fn generic_house_response(status: StatusCode) -> Response {
    house_response(&ErrorResponse::generic(status.as_u16()))
}

#[cfg(test)]
#[path = "error_house_tests.rs"]
mod tests;
