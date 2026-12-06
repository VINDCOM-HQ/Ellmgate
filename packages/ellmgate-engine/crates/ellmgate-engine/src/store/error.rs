use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use ellmgate_engine_store::StoreError;
use serde_json::json;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RepoError {
    Locked,
    Unavailable,
    InvalidRecord(&'static str),
    Store(StoreError),
}

pub type RepoResult<T> = Result<T, RepoError>;

impl RepoError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Locked => "storage_locked",
            Self::Unavailable => "storage_unavailable",
            Self::InvalidRecord(_) => "invalid_request",
            Self::Store(error) => error.code(),
        }
    }

    pub fn status(&self) -> StatusCode {
        match self {
            Self::Locked => StatusCode::UNAUTHORIZED,
            Self::InvalidRecord(_) => StatusCode::BAD_REQUEST,
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
            Self::Store(error) => store_status(error),
        }
    }

    pub fn message(&self) -> &'static str {
        match self {
            Self::Locked => "Sign in to access local sessions.",
            Self::Unavailable => "Local sessions are unavailable.",
            Self::InvalidRecord(_) => "The request is not valid.",
            Self::Store(error) => store_message(error),
        }
    }

    pub fn is_conflict(&self) -> bool {
        matches!(self, Self::Store(StoreError::Conflict))
    }
}

fn store_status(error: &StoreError) -> StatusCode {
    match error {
        StoreError::SessionBusy | StoreError::Conflict | StoreError::LeaseLost => {
            StatusCode::CONFLICT
        }
        StoreError::NotFound => StatusCode::NOT_FOUND,
        StoreError::InvalidInput(_) | StoreError::Constraint => StatusCode::BAD_REQUEST,
        StoreError::Busy => StatusCode::SERVICE_UNAVAILABLE,
        StoreError::NewerSchema { .. }
        | StoreError::UnsupportedFilesystem { .. }
        | StoreError::StoreIdMismatch
        | StoreError::Corrupt
        | StoreError::Faulted { .. }
        | StoreError::Io(_)
        | StoreError::Sqlite(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

fn store_message(error: &StoreError) -> &'static str {
    match error {
        StoreError::SessionBusy => "The session is running a turn in another Ellmgate window.",
        StoreError::Conflict => "The record changed since it was read. Reload and try again.",
        StoreError::LeaseLost => "The session turn was taken over by another Ellmgate window.",
        StoreError::NotFound => "Not found",
        StoreError::InvalidInput(_) | StoreError::Constraint => "The request is not valid.",
        StoreError::Busy => "Local sessions are busy. Try again.",
        StoreError::NewerSchema { .. } => "Ellmgate was updated, restart.",
        StoreError::UnsupportedFilesystem { .. } => {
            "Local sessions cannot be stored on a network drive."
        }
        StoreError::StoreIdMismatch | StoreError::Corrupt | StoreError::Faulted { .. } => {
            "Local sessions are disabled after an integrity failure."
        }
        StoreError::Io(_) | StoreError::Sqlite(_) => "Local sessions are unavailable.",
    }
}

impl From<StoreError> for RepoError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl std::fmt::Display for RepoError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Locked => formatter.write_str(
                "enterprise local storage is locked until a verified runtime identity is established",
            ),
            Self::Unavailable => formatter.write_str("local session storage is unavailable"),
            Self::InvalidRecord(what) => write!(formatter, "invalid session record: {what}"),
            Self::Store(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for RepoError {}

impl IntoResponse for RepoError {
    fn into_response(self) -> Response {
        let status = self.status();
        let body = json!({
            "error": {
                "code": self.code(),
                "message": self.message(),
                "status": status.as_u16(),
            }
        });
        let mut response = (status, Json(body)).into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    }
}
