use axum::async_trait;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{FromRequest, FromRequestParts, Query, Request};
use axum::http::header::CONTENT_TYPE;
use axum::http::request::Parts;
use serde::de::DeserializeOwned;

use crate::api_errors::{ApiError, ErrorCode};

const QUERY_STRING_INVALID: &str = "The query string is not valid";

pub(crate) struct V1Json<T>(pub(crate) T);

pub(crate) struct OptionalJson<T>(pub(crate) T);

pub(crate) struct V1Query<T>(pub(crate) T);

pub(crate) struct Workspace(pub(crate) String);

impl Workspace {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    pub(crate) fn project(&self) -> String {
        crate::store::workspace_of(&self.0)
    }
}

fn is_json(request: &Request) -> bool {
    request
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .is_some_and(|media| {
            media.eq_ignore_ascii_case("application/json")
                || media.to_ascii_lowercase().ends_with("+json")
        })
}

fn body_error(rejection: BytesRejection) -> ApiError {
    match rejection {
        BytesRejection::FailedToBufferBody(_) => ApiError::new(ErrorCode::PayloadTooLarge),
        _ => ApiError::new(ErrorCode::InvalidRequest),
    }
}

pub(crate) fn parse_json<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(bytes)
        .map_err(|error| ApiError::invalid_request("body", &error.to_string()))
}

async fn read_body(request: Request, state: &()) -> Result<Bytes, ApiError> {
    Bytes::from_request(request, state)
        .await
        .map_err(body_error)
}

#[async_trait]
impl<S, T> FromRequest<S> for V1Json<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(request: Request, _state: &S) -> Result<Self, Self::Rejection> {
        if !is_json(&request) {
            return Err(ApiError::new(ErrorCode::UnsupportedMediaType));
        }
        let bytes = read_body(request, &()).await?;
        parse_json(&bytes).map(Self)
    }
}

#[async_trait]
impl<S, T> FromRequest<S> for OptionalJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned + Default,
{
    type Rejection = ApiError;

    async fn from_request(request: Request, _state: &S) -> Result<Self, Self::Rejection> {
        let json = is_json(&request);
        let bytes = read_body(request, &()).await?;
        if bytes.is_empty() {
            return Ok(Self(T::default()));
        }
        if !json {
            return Err(ApiError::new(ErrorCode::UnsupportedMediaType));
        }
        parse_json(&bytes).map(Self)
    }
}

#[async_trait]
impl<S, T> FromRequestParts<S> for V1Query<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(value)| Self(value))
            .map_err(|_: QueryRejection| ApiError::invalid_request("", QUERY_STRING_INVALID))
    }
}

#[async_trait]
impl<S> FromRequestParts<S> for Workspace
where
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let directory = match super::workspace_header::from_headers(&parts.headers) {
            Ok(Some(path)) => path,
            Ok(None) => std::env::var("ELLMGATE_DIRECTORY").unwrap_or_default(),
            Err(_) => return Err(ApiError::new(ErrorCode::InvalidWorkspace)),
        };
        crate::project::warm_project_id(&directory).await;
        Ok(Self(directory))
    }
}
