use std::sync::Arc;

use async_trait::async_trait;
use axum::body::{Body, Bytes};
use axum::extract::{MatchedPath, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ellmgate_gateway_api::integration_keys::{IDEMPOTENCY_KEY_HEADER, valid_idempotency_key};
use ellmgate_gateway_api::routes::{Method, Route, find};
use futures::StreamExt;
use redis::aio::ConnectionManager;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::auth_context::AuthContext;
use crate::error::{BadRequestInfo, GatewayError};
use crate::ratelimit::RateLimiter;
use gateway_core::service_refusal::ServiceRefusal;

const RUNNING_TTL_SECONDS: u64 = 60 * 60;
const REPLAY_TTL_SECONDS: u64 = 24 * 60 * 60;
const MAX_REQUEST_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_RECORDED_BYTES: usize = 4 * 1024 * 1024;
const IN_PROGRESS_RETRY_AFTER_SECONDS: u64 = 1;
const UNREADABLE_BODY: &str = "the request body could not be read";

const KEY_REUSED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::CONFLICT,
    "idempotency_key_reused",
    "This Idempotency-Key was already used for a different request",
);
const KEY_IN_PROGRESS: ServiceRefusal = ServiceRefusal::new(
    StatusCode::CONFLICT,
    "idempotency_key_in_progress",
    "A request with this Idempotency-Key is still running",
)
.retrying_after(IN_PROGRESS_RETRY_AFTER_SECONDS);
const STORE_UNAVAILABLE: ServiceRefusal = ServiceRefusal::new(
    StatusCode::SERVICE_UNAVAILABLE,
    "service_unavailable",
    "The request could not be checked for a replay",
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordedReply {
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Slot {
    pub fingerprint: String,
    pub reply: Option<RecordedReply>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Claim {
    Run,
    Existing(Slot),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoreUnavailable;

#[async_trait]
pub trait IdempotencyStore: Send + Sync {
    async fn claim(&self, key: &str, running: &Slot) -> Result<Claim, StoreUnavailable>;
    async fn commit(&self, key: &str, done: &Slot);
    async fn release(&self, key: &str);
}

pub struct RedisIdempotencyStore {
    redis: ConnectionManager,
}

impl RedisIdempotencyStore {
    #[must_use]
    pub fn new(redis: ConnectionManager) -> Self {
        Self { redis }
    }
}

#[async_trait]
impl IdempotencyStore for RedisIdempotencyStore {
    async fn claim(&self, key: &str, running: &Slot) -> Result<Claim, StoreUnavailable> {
        let value = serde_json::to_string(running).map_err(|_| StoreUnavailable)?;
        let mut connection = self.redis.clone();
        let stored: Option<()> = redis::cmd("SET")
            .arg(key)
            .arg(value)
            .arg("NX")
            .arg("EX")
            .arg(RUNNING_TTL_SECONDS)
            .query_async(&mut connection)
            .await
            .map_err(|_| StoreUnavailable)?;
        if stored.is_some() {
            return Ok(Claim::Run);
        }
        let existing: Option<String> = redis::cmd("GET")
            .arg(key)
            .query_async(&mut connection)
            .await
            .map_err(|_| StoreUnavailable)?;
        existing
            .and_then(|raw| serde_json::from_str::<Slot>(&raw).ok())
            .map(Claim::Existing)
            .ok_or(StoreUnavailable)
    }

    async fn commit(&self, key: &str, done: &Slot) {
        let Ok(value) = serde_json::to_string(done) else {
            self.release(key).await;
            return;
        };
        let mut connection = self.redis.clone();
        let stored: Result<(), redis::RedisError> = redis::cmd("SET")
            .arg(key)
            .arg(value)
            .arg("EX")
            .arg(REPLAY_TTL_SECONDS)
            .query_async(&mut connection)
            .await;
        if stored.is_err() {
            tracing::warn!(
                event = "idempotency_commit",
                "a reply could not be kept for its Idempotency-Key"
            );
            self.release(key).await;
        }
    }

    async fn release(&self, key: &str) {
        let mut connection = self.redis.clone();
        let removed: Result<(), redis::RedisError> = redis::cmd("DEL")
            .arg(key)
            .query_async(&mut connection)
            .await;
        if removed.is_err() {
            tracing::warn!(
                event = "idempotency_release",
                "an Idempotency-Key could not be released"
            );
        }
    }
}

fn optional_route(method: &axum::http::Method, path: &str) -> Option<&'static Route> {
    if method != axum::http::Method::POST {
        return None;
    }
    find(Method::Post, path)
        .filter(|route| route.accepts_idempotency_key() && !route.requires_idempotency_key())
}

fn key_of(headers: &HeaderMap) -> Option<Result<String, GatewayError>> {
    let value = headers.get(IDEMPOTENCY_KEY_HEADER)?;
    Some(
        value
            .to_str()
            .ok()
            .filter(|key| valid_idempotency_key(key))
            .map(str::to_string)
            .ok_or_else(|| {
                GatewayError::BadRequest(BadRequestInfo::with_param(
                    "an Idempotency-Key must be 16 to 128 URL-safe characters",
                    "Idempotency-Key",
                ))
            }),
    )
}

#[must_use]
pub fn store_key(auth: &AuthContext, key: &str) -> String {
    let principal = auth
        .integration_key_id()
        .map_or_else(|| auth.user().to_string(), |id| format!("igk:{id}"));
    format!("ibgw:idem:{}:{principal}:{key}", auth.tenant())
}

#[must_use]
pub fn fingerprint(method: &str, target: &str, body: &[u8], variant: Option<&[u8]>) -> String {
    let mut digest = Sha256::new();
    for part in [method.as_bytes(), target.as_bytes(), body]
        .into_iter()
        .chain(variant)
    {
        digest.update((part.len() as u64).to_be_bytes());
        digest.update(part);
    }
    hex::encode(digest.finalize())
}

fn header_text(headers: &HeaderMap, name: header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn replay(recorded: &RecordedReply) -> Response {
    let Ok(body) = STANDARD.decode(&recorded.body) else {
        return GatewayError::Refused(STORE_UNAVAILABLE).into_response();
    };
    let mut response = (StatusCode::OK, Body::from(body)).into_response();
    for (name, value) in [
        (header::CONTENT_TYPE, &recorded.content_type),
        (header::LOCATION, &recorded.location),
    ] {
        if let Some(value) = value
            .as_deref()
            .and_then(|raw| HeaderValue::from_str(raw).ok())
        {
            response.headers_mut().insert(name, value);
        }
    }
    response
}

fn is_event_stream(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
}

struct Recording {
    store: Arc<dyn IdempotencyStore>,
    key: String,
    fingerprint: String,
    content_type: Option<String>,
    location: Option<String>,
    body: Vec<u8>,
    overflowed: bool,
    finished: bool,
}

impl Recording {
    fn slot(&self) -> Slot {
        Slot {
            fingerprint: self.fingerprint.clone(),
            reply: Some(RecordedReply {
                content_type: self.content_type.clone(),
                location: self.location.clone(),
                body: STANDARD.encode(&self.body),
            }),
        }
    }

    fn take(&mut self, chunk: &Bytes) {
        if self.overflowed || self.body.len().saturating_add(chunk.len()) > MAX_RECORDED_BYTES {
            self.overflowed = true;
            self.body.clear();
            return;
        }
        self.body.extend_from_slice(chunk);
    }

    async fn finish(mut self) {
        self.finished = true;
        if self.overflowed {
            self.store.release(&self.key).await;
        } else {
            self.store.commit(&self.key, &self.slot()).await;
        }
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        let store = self.store.clone();
        let key = std::mem::take(&mut self.key);
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { store.release(&key).await });
        }
    }
}

fn recorded_stream(response: Response, recording: Recording) -> Response {
    let (parts, body) = response.into_parts();
    let stream = futures::stream::unfold(
        (body.into_data_stream(), Some(recording)),
        |(mut body, mut recording)| async move {
            match body.next().await {
                Some(Ok(chunk)) => {
                    if let Some(recording) = recording.as_mut() {
                        recording.take(&chunk);
                    }
                    Some((Ok(chunk), (body, recording)))
                }
                Some(Err(error)) => Some((Err(error), (body, None))),
                None => {
                    if let Some(recording) = recording.take() {
                        recording.finish().await;
                    }
                    None
                }
            }
        },
    );
    Response::from_parts(parts, Body::from_stream(stream))
}

async fn recorded_reply(response: Response, mut recording: Recording) -> Response {
    let (parts, body) = response.into_parts();
    match axum::body::to_bytes(body, usize::MAX).await {
        Ok(bytes) => {
            recording.take(&bytes);
            recording.finish().await;
            Response::from_parts(parts, Body::from(bytes))
        }
        Err(_) => {
            drop(recording);
            GatewayError::Refused(STORE_UNAVAILABLE).into_response()
        }
    }
}

fn unread_body(error: axum::Error) -> Response {
    if error
        .into_inner()
        .downcast_ref::<http_body_util::LengthLimitError>()
        .is_some()
    {
        return gateway_core::error_house::generic_house_response(StatusCode::PAYLOAD_TOO_LARGE);
    }
    GatewayError::BadRequest(BadRequestInfo::new(UNREADABLE_BODY)).into_response()
}

pub async fn honour_with(
    store: Arc<dyn IdempotencyStore>,
    request: Request,
    next: Next,
) -> Response {
    let path = request
        .extensions()
        .get::<MatchedPath>()
        .map(|matched| matched.as_str().to_string());
    let Some(route) = path
        .as_deref()
        .and_then(|path| optional_route(request.method(), path))
    else {
        return next.run(request).await;
    };
    let key = match key_of(request.headers()) {
        None => return next.run(request).await,
        Some(Err(error)) => return error.into_response(),
        Some(Ok(key)) => key,
    };
    let Some(auth) = request.extensions().get::<AuthContext>().cloned() else {
        return next.run(request).await;
    };
    let (parts, body) = request.into_parts();
    let bytes = match axum::body::to_bytes(body, MAX_REQUEST_BYTES).await {
        Ok(bytes) => bytes,
        Err(error) => return unread_body(error),
    };
    let target = parts
        .uri
        .path_and_query()
        .map_or_else(|| parts.uri.path().to_string(), |target| target.to_string());
    let negotiated_id = route.reply == ellmgate_gateway_api::routes::Reply::TurnStream
        && super::chat::wants_assistant_message_id(&parts.headers);
    let fingerprint = fingerprint(
        parts.method.as_str(),
        &target,
        &bytes,
        negotiated_id.then_some(b"assistant-message-id=1"),
    );
    let store_key = store_key(&auth, &key);
    let running = Slot {
        fingerprint: fingerprint.clone(),
        reply: None,
    };
    match store.claim(&store_key, &running).await {
        Err(StoreUnavailable) => return GatewayError::Refused(STORE_UNAVAILABLE).into_response(),
        Ok(Claim::Existing(slot)) if slot.fingerprint != fingerprint => {
            return GatewayError::Refused(KEY_REUSED).into_response();
        }
        Ok(Claim::Existing(Slot {
            reply: Some(recorded),
            ..
        })) => return replay(&recorded),
        Ok(Claim::Existing(_)) => return GatewayError::Refused(KEY_IN_PROGRESS).into_response(),
        Ok(Claim::Run) => {}
    }
    let response = next
        .run(Request::from_parts(parts, Body::from(bytes)))
        .await;
    if !response.status().is_success() {
        store.release(&store_key).await;
        return response;
    }
    let recording = Recording {
        store,
        key: store_key,
        fingerprint,
        content_type: header_text(response.headers(), header::CONTENT_TYPE),
        location: header_text(response.headers(), header::LOCATION),
        body: Vec::new(),
        overflowed: false,
        finished: false,
    };
    if is_event_stream(response.headers()) {
        recorded_stream(response, recording)
    } else {
        recorded_reply(response, recording).await
    }
}

pub async fn honour(
    State(rate_limiter): State<RateLimiter>,
    request: Request,
    next: Next,
) -> Response {
    let store: Arc<dyn IdempotencyStore> =
        Arc::new(RedisIdempotencyStore::new(rate_limiter.redis().clone()));
    honour_with(store, request, next).await
}

#[cfg(test)]
#[path = "idempotency_tests.rs"]
mod tests;
