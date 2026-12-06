use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};

use crate::api_errors::{ApiError, ErrorCode};

pub(crate) const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";
const MIN_KEY_CHARS: usize = 16;
const MAX_KEY_CHARS: usize = 128;
const REPLAY_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_ENTRIES: usize = 1024;
const MAX_RECORDED_BYTES: usize = 1024 * 1024;
const DEFAULT_BODY_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(crate) struct Scope {
    operation: &'static str,
    body_limit: usize,
}

impl Scope {
    pub(crate) const fn new(operation: &'static str, body_limit: Option<usize>) -> Self {
        Self {
            operation,
            body_limit: match body_limit {
                Some(limit) => limit,
                None => DEFAULT_BODY_LIMIT,
            },
        }
    }
}

#[derive(Clone)]
struct Recorded {
    location: Option<HeaderValue>,
    content_type: Option<HeaderValue>,
    body: Bytes,
}

#[derive(Clone)]
enum Slot {
    Running,
    Done(Recorded),
}

struct Entry {
    fingerprint: [u8; 32],
    stored_at: Instant,
    slot: Slot,
}

type StoreKey = (&'static str, String);

fn store() -> MutexGuard<'static, HashMap<StoreKey, Entry>> {
    static STORE: OnceLock<Mutex<HashMap<StoreKey, Entry>>> = OnceLock::new();
    STORE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn well_formed(key: &str) -> bool {
    (MIN_KEY_CHARS..=MAX_KEY_CHARS).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn fingerprint(request: &Request, body: &Bytes) -> [u8; 32] {
    let workspace = request
        .headers()
        .get(super::workspace_header::WORKSPACE_HEADER)
        .map(HeaderValue::as_bytes)
        .unwrap_or_default();
    let target = request
        .uri()
        .path_and_query()
        .map(|target| target.as_str())
        .unwrap_or_default();
    let mut digest = Sha256::new();
    for part in [
        request.method().as_str().as_bytes(),
        target.as_bytes(),
        workspace,
        body.as_ref(),
    ] {
        digest.update((part.len() as u64).to_be_bytes());
        digest.update(part);
    }
    digest.finalize().into()
}

fn evict(entries: &mut HashMap<StoreKey, Entry>, now: Instant) {
    entries.retain(|_, entry| now.duration_since(entry.stored_at) < REPLAY_TTL);
    while entries.len() >= MAX_ENTRIES {
        let oldest = entries
            .iter()
            .filter(|(_, entry)| matches!(entry.slot, Slot::Done(_)))
            .min_by_key(|(_, entry)| entry.stored_at)
            .map(|(key, _)| key.clone());
        match oldest {
            Some(key) => entries.remove(&key),
            None => return,
        };
    }
}

enum Claim {
    Run(Reservation),
    Replay(Recorded),
    Refuse(ErrorCode),
}

fn claim(key: StoreKey, fingerprint: [u8; 32]) -> Claim {
    let mut entries = store();
    let now = Instant::now();
    evict(&mut entries, now);
    match entries.get(&key) {
        Some(entry) if entry.fingerprint != fingerprint => {
            Claim::Refuse(ErrorCode::IdempotencyKeyReused)
        }
        Some(entry) => match &entry.slot {
            Slot::Running => Claim::Refuse(ErrorCode::IdempotencyKeyInProgress),
            Slot::Done(recorded) => Claim::Replay(recorded.clone()),
        },
        None => {
            entries.insert(
                key.clone(),
                Entry {
                    fingerprint,
                    stored_at: now,
                    slot: Slot::Running,
                },
            );
            Claim::Run(Reservation {
                key: Some(key),
                fingerprint,
            })
        }
    }
}

struct Reservation {
    key: Option<StoreKey>,
    fingerprint: [u8; 32],
}

impl Reservation {
    fn commit(mut self, recorded: Recorded) {
        if let Some(key) = self.key.take() {
            store().insert(
                key,
                Entry {
                    fingerprint: self.fingerprint,
                    stored_at: Instant::now(),
                    slot: Slot::Done(recorded),
                },
            );
        }
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            store().remove(&key);
        }
    }
}

fn replay(recorded: Recorded) -> Response {
    let mut response = (StatusCode::OK, Body::from(recorded.body)).into_response();
    let headers = response.headers_mut();
    if let Some(content_type) = recorded.content_type {
        headers.insert(header::CONTENT_TYPE, content_type);
    }
    if let Some(location) = recorded.location {
        headers.insert(header::LOCATION, location);
    }
    response
}

fn malformed_key() -> Response {
    ApiError::invalid_request(
        IDEMPOTENCY_KEY_HEADER,
        "Idempotency-Key must be 16 to 128 letters, digits, hyphens or underscores",
    )
    .into_response()
}

fn key_of(headers: &HeaderMap) -> Option<Result<String, ()>> {
    let value = headers.get(IDEMPOTENCY_KEY_HEADER)?;
    Some(
        value
            .to_str()
            .ok()
            .filter(|key| well_formed(key))
            .map(str::to_string)
            .ok_or(()),
    )
}

async fn recorded(reservation: Reservation, response: Response) -> Response {
    let (parts, body) = response.into_parts();
    let Ok(bytes) = to_bytes(body, MAX_RECORDED_BYTES).await else {
        return ApiError::new(ErrorCode::InternalError).into_response();
    };
    reservation.commit(Recorded {
        location: parts.headers.get(header::LOCATION).cloned(),
        content_type: parts.headers.get(header::CONTENT_TYPE).cloned(),
        body: bytes.clone(),
    });
    Response::from_parts(parts, Body::from(bytes))
}

pub(crate) async fn honour(State(scope): State<Scope>, request: Request, next: Next) -> Response {
    let key = match key_of(request.headers()) {
        None => return next.run(request).await,
        Some(Err(())) => return malformed_key(),
        Some(Ok(key)) => key,
    };
    let (parts, body) = request.into_parts();
    let Ok(bytes) = to_bytes(body, scope.body_limit).await else {
        return ApiError::new(ErrorCode::PayloadTooLarge).into_response();
    };
    let request = Request::from_parts(parts, Body::from(bytes.clone()));
    match claim((scope.operation, key), fingerprint(&request, &bytes)) {
        Claim::Refuse(ErrorCode::IdempotencyKeyInProgress) => {
            ApiError::new(ErrorCode::IdempotencyKeyInProgress)
                .with_retry_after(1)
                .into_response()
        }
        Claim::Refuse(code) => ApiError::new(code).into_response(),
        Claim::Replay(recorded) => replay(recorded),
        Claim::Run(reservation) => {
            let response = next.run(request).await;
            if response.status().is_success() {
                recorded(reservation, response).await
            } else {
                response
            }
        }
    }
}

#[cfg(test)]
#[path = "idempotency_tests.rs"]
mod tests;
