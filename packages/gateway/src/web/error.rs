use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::errors::ErrorResponse;
use gateway_core::web_denial::{WebDenial, WebDenialReason};
use serde::Serialize;
use serde_json::{Map, Value, json};

use ellmgate_web_category_pack::Reason;

use crate::error::GatewayError;
use crate::web::event_detail::EventDetail;

pub const WEB_ACCESS_DENIED: &str = "web_access_denied";
pub const WEB_SEARCH_UNAVAILABLE: &str = "web_search_unavailable";
pub const INVALID_REQUEST: &str = "invalid_request";
pub const WEB_PRIVATE_ADDRESS: &str = "web_private_address";
pub const WEB_FETCH_FAILED: &str = "web_fetch_failed";
pub const WEB_RATE_LIMITED: &str = "web_rate_limited";
pub const WEB_INTERNAL_ERROR: &str = "web_internal_error";
pub const RATE_LIMIT_WINDOW_SECS: u64 = 60;

pub const ACCESS_DENIED_MESSAGE: &str = "This organisation's web access policy does not permit this web request. Do not try to reach it another way.";
pub const PRIVATE_ADDRESS_MESSAGE: &str =
    "That is a private or internal address. Only public internet addresses can be fetched.";
pub const FETCH_FAILED_MESSAGE: &str =
    "The page could not be fetched. Check the address or try another source.";
pub const SEARCH_UNAVAILABLE_MESSAGE: &str =
    "Web access is unavailable right now. Try again shortly.";
pub const RATE_LIMITED_MESSAGE: &str =
    "Too many web requests in the last minute. Wait a moment before trying again.";
pub const INTERNAL_ERROR_MESSAGE: &str = "The web request could not be completed because of an internal gateway error. Try again shortly.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FetchFailure {
    NotText,
    PdfUnreadable,
    PdfTooLarge,
    PdfTimeout,
    PdfReaderUnavailable,
    FetchFailed,
    Unresolved,
    Unreachable,
    Timeout,
    HttpError,
    TooManyRedirects,
    InvalidRedirect,
    UnreadableResponse,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unavailability {
    NotConfigured,
    IndexMisconfigured,
    ClientUnavailable,
    IndexUnreachable,
    IndexThrottled,
    IndexError,
    IndexMalformed,
    NoEnginesReachable,
    PolicyUnavailable,
    CategoryPackUnavailable,
    ThreatFeedUnavailable,
    ServiceUnavailable,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct WebErrorFacts {
    details: Map<String, Value>,
    denial: Option<WebDenial>,
    host: Option<String>,
    detail: Option<EventDetail>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebError {
    status: StatusCode,
    code: &'static str,
    message: &'static str,
    facts: Box<WebErrorFacts>,
}

fn reason_value(reason: impl Serialize) -> Value {
    serde_json::to_value(reason).unwrap_or(Value::Null)
}

fn denial_reason(reason: &Reason) -> (WebDenialReason, Option<String>) {
    match reason {
        Reason::Category(id) => (WebDenialReason::Category, Some(id.clone())),
        Reason::ThreatFeed => (WebDenialReason::ThreatFeed, None),
        Reason::UnrecognisedHost => (WebDenialReason::UnrecognisedHost, None),
        Reason::CategoriesUnavailable | Reason::ThreatFeedUnavailable => {
            (WebDenialReason::CheckUnavailable, None)
        }
        Reason::CustomDomain => (WebDenialReason::CustomDomain, None),
        Reason::NotAllowlisted => (WebDenialReason::NotAllowlisted, None),
    }
}

impl WebError {
    fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
            facts: Box::default(),
        }
    }

    fn with_facts(self, facts: WebErrorFacts) -> Self {
        Self {
            facts: Box::new(facts),
            ..self
        }
    }

    fn with_entry(self, key: &str, value: Value) -> Self {
        let mut details = self.facts.details.clone();
        details.insert(key.to_string(), value);
        let facts = WebErrorFacts {
            details,
            ..(*self.facts).clone()
        };
        self.with_facts(facts)
    }

    #[must_use]
    pub fn with_host(self, host: &str) -> Self {
        let named = self.with_entry("host", Value::String(host.to_string()));
        let facts = WebErrorFacts {
            host: Some(host.to_string()),
            ..(*named.facts).clone()
        };
        named.with_facts(facts)
    }

    #[must_use]
    pub fn with_upstream_status(self, status: u16) -> Self {
        self.with_entry("upstreamStatus", Value::from(status))
    }

    #[must_use]
    pub fn with_media_type(self, media_type: &str) -> Self {
        self.with_entry("mediaType", Value::String(media_type.to_string()))
    }

    #[must_use]
    pub fn with_maximum(self, maximum: u64) -> Self {
        self.with_entry("maximum", Value::from(maximum))
    }

    fn denying(denial: WebDenial, detail: EventDetail) -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            WEB_ACCESS_DENIED,
            ACCESS_DENIED_MESSAGE,
        )
        .with_facts(WebErrorFacts {
            details: denial.details(),
            host: denial.host.clone(),
            denial: Some(denial),
            detail: Some(detail),
        })
    }

    pub fn invalid(path: &str, message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            INVALID_REQUEST,
            gateway_core::error::INVALID_REQUEST_MESSAGE,
        )
        .with_entry(
            "issues",
            json!([{ "path": path, "message": message.into() }]),
        )
    }

    pub fn denied_for(host: &str, reason: &Reason) -> Self {
        let (denial_reason, category_id) = denial_reason(reason);
        Self::denying(
            WebDenial {
                category_id,
                ..WebDenial::of_host(host, denial_reason)
            },
            EventDetail::from_reason(reason),
        )
    }

    pub fn unverifiable(
        reason: WebDenialReason,
        maximum: Option<u64>,
        detail: ellmgate_gateway_api::web::WebAccessDetail,
    ) -> Self {
        Self::denying(
            WebDenial::unchecked(reason, maximum),
            EventDetail::of(detail),
        )
    }

    pub fn private_address(host: &str) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            WEB_PRIVATE_ADDRESS,
            PRIVATE_ADDRESS_MESSAGE,
        )
        .with_host(host)
    }

    pub fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            WEB_INTERNAL_ERROR,
            INTERNAL_ERROR_MESSAGE,
        )
    }

    pub fn fetch_failed(reason: FetchFailure) -> Self {
        Self::new(
            StatusCode::BAD_GATEWAY,
            WEB_FETCH_FAILED,
            FETCH_FAILED_MESSAGE,
        )
        .with_entry("reason", reason_value(reason))
    }

    pub fn unavailable(reason: Unavailability) -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            WEB_SEARCH_UNAVAILABLE,
            SEARCH_UNAVAILABLE_MESSAGE,
        )
        .with_entry("reason", reason_value(reason))
    }

    pub fn rate_limited() -> Self {
        Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            WEB_RATE_LIMITED,
            RATE_LIMITED_MESSAGE,
        )
    }

    pub fn tool_policy_blocked() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            gateway_core::error::TOOL_POLICY_BLOCKED_CODE,
            gateway_core::error::TOOL_POLICY_BLOCKED_MESSAGE,
        )
    }

    pub fn refused(refusal: gateway_core::service_refusal::ServiceRefusal) -> Self {
        Self::new(refusal.status(), refusal.code(), refusal.message())
    }

    pub fn policy_unavailable() -> Self {
        Self::unavailable(Unavailability::PolicyUnavailable)
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn message(&self) -> &'static str {
        self.message
    }

    pub fn details(&self) -> &Map<String, Value> {
        &self.facts.details
    }

    pub fn reason(&self) -> Option<&str> {
        self.facts.details.get("reason").and_then(Value::as_str)
    }

    pub fn denial(&self) -> Option<&WebDenial> {
        self.facts.denial.as_ref()
    }

    pub fn host(&self) -> Option<&str> {
        self.facts.host.as_deref()
    }

    pub fn detail(&self) -> Option<&EventDetail> {
        self.facts.detail.as_ref()
    }

    pub fn from_gateway(error: GatewayError) -> Self {
        match error {
            GatewayError::RateLimited | GatewayError::BudgetExceeded => Self::rate_limited(),
            GatewayError::BadRequest(info) => {
                Self::invalid(info.param.as_deref().unwrap_or_default(), info.detail)
            }
            GatewayError::AdminConsoleUnavailable => Self::policy_unavailable(),
            GatewayError::Forbidden(gateway_core::error::ForbiddenReason::ToolPolicyBlocked) => {
                Self::tool_policy_blocked()
            }
            GatewayError::Forbidden(reason) => Self::invalid("", reason.client_message()),
            GatewayError::Refused(refusal)
                if refusal.code() == crate::tool_approval::APPROVAL_REQUIRED.code() =>
            {
                Self::refused(refusal)
            }
            GatewayError::Refused(refusal) if refusal.status().is_client_error() => {
                Self::invalid("", refusal.message())
            }
            GatewayError::ServiceUnavailable | GatewayError::IdentityResolutionUnavailable => {
                Self::unavailable(Unavailability::ServiceUnavailable)
            }
            other => {
                tracing::warn!(error = %other, "web request failed inside the gateway");
                Self::internal()
            }
        }
    }
}

impl std::fmt::Display for WebError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message)
    }
}

impl std::error::Error for WebError {}

pub fn seconds_until_window_resets(now_epoch_secs: u64) -> u64 {
    RATE_LIMIT_WINDOW_SECS - now_epoch_secs % RATE_LIMIT_WINDOW_SECS
}

fn retry_after_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(RATE_LIMIT_WINDOW_SECS, |elapsed| {
            seconds_until_window_resets(elapsed.as_secs())
        })
}

impl WebError {
    pub fn envelope(&self) -> ErrorResponse {
        let error = ErrorResponse::new(self.code, self.message, self.status.as_u16());
        let error = if self.facts.details.is_empty() {
            error
        } else {
            error.with_details(self.facts.details.clone())
        };
        if self.status == StatusCode::TOO_MANY_REQUESTS {
            error.with_retry_after(retry_after_now())
        } else {
            error
        }
    }
}

impl IntoResponse for WebError {
    fn into_response(self) -> Response {
        gateway_core::error_house::house_response(&self.envelope())
    }
}

#[cfg(test)]
#[path = "error_tests.rs"]
mod tests;
