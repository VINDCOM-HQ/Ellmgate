use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use serde_json::json;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReplyRefusal {
    NotPending,
    AlwaysNotPermitted,
}

impl ReplyRefusal {
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotPending => "approval_not_pending",
            Self::AlwaysNotPermitted => "allow_always_not_permitted",
        }
    }

    pub const fn status(self) -> StatusCode {
        match self {
            Self::NotPending => StatusCode::NOT_FOUND,
            Self::AlwaysNotPermitted => StatusCode::CONFLICT,
        }
    }

    pub const fn message(self) -> &'static str {
        match self {
            Self::NotPending => "This approval request is no longer waiting for an answer.",
            Self::AlwaysNotPermitted => "Your administrator requires approval every time",
        }
    }
}

impl std::fmt::Display for ReplyRefusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.code())
    }
}

impl std::error::Error for ReplyRefusal {}

impl IntoResponse for ReplyRefusal {
    fn into_response(self) -> Response {
        let body = json!({
            "error": {
                "code": self.code(),
                "message": self.message(),
                "status": self.status().as_u16(),
            }
        });
        let mut response = (self.status(), Json(body)).into_response();
        let headers = response.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(
            HeaderName::from_static(crate::api_errors::ERROR_CODE_HEADER),
            HeaderValue::from_static(self.code()),
        );
        response
    }
}
