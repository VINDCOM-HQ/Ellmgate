use axum::http::StatusCode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceRefusal {
    status: StatusCode,
    code: &'static str,
    message: &'static str,
    retry_after_seconds: Option<u64>,
}

pub const SERVICE_REFUSAL_RETRY_AFTER_SECONDS: u64 = 5;

pub const PROVIDER_NOT_CONFIGURED_MESSAGE: &str =
    "The model provider is not available. Contact your administrator.";

pub const PROVIDER_NOT_CONFIGURED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::SERVICE_UNAVAILABLE,
    "provider_not_configured",
    PROVIDER_NOT_CONFIGURED_MESSAGE,
);

pub const PROVIDER_REQUEST_REJECTED_MESSAGE: &str = "The model provider rejected this request. If it includes an attachment, the model may not accept that file type.";

pub const PROVIDER_REQUEST_REJECTED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::BAD_REQUEST,
    "provider_request_rejected",
    PROVIDER_REQUEST_REJECTED_MESSAGE,
);

impl ServiceRefusal {
    #[must_use]
    pub const fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        let retry_after_seconds = if status.as_u16() == 503 || status.as_u16() == 429 {
            Some(SERVICE_REFUSAL_RETRY_AFTER_SECONDS)
        } else {
            None
        };
        Self {
            status,
            code,
            message,
            retry_after_seconds,
        }
    }

    #[must_use]
    pub const fn retrying_after(self, seconds: u64) -> Self {
        Self {
            retry_after_seconds: Some(seconds),
            ..self
        }
    }

    #[must_use]
    pub const fn status(&self) -> StatusCode {
        self.status
    }

    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.code
    }

    #[must_use]
    pub const fn message(&self) -> &'static str {
        self.message
    }

    #[must_use]
    pub const fn retry_after_seconds(&self) -> Option<u64> {
        self.retry_after_seconds
    }
}

#[cfg(test)]
#[path = "service_refusal_tests.rs"]
mod tests;
