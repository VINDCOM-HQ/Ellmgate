use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::Router;
use axum::routing::post;
use tower::ServiceExt;
use uuid::Uuid;

use super::*;
use crate::ids::{TenantId, UserId};

const KEY: &str = "idempotency-key-0000000001";
const SESSIONS: &str = "/api/v1/sessions";

type TestResult = Result<(), Box<dyn std::error::Error>>;

#[derive(Default)]
struct MemoryStore {
    slots: Mutex<HashMap<String, Slot>>,
    unavailable: bool,
}

#[async_trait]
impl IdempotencyStore for MemoryStore {
    async fn claim(&self, key: &str, running: &Slot) -> Result<Claim, StoreUnavailable> {
        if self.unavailable {
            return Err(StoreUnavailable);
        }
        let mut slots = self.slots.lock().map_err(|_| StoreUnavailable)?;
        match slots.get(key) {
            Some(slot) => Ok(Claim::Existing(slot.clone())),
            None => {
                slots.insert(key.to_string(), running.clone());
                Ok(Claim::Run)
            }
        }
    }

    async fn commit(&self, key: &str, done: &Slot) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.insert(key.to_string(), done.clone());
        }
    }

    async fn release(&self, key: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(key);
        }
    }
}

struct Harness {
    store: Arc<MemoryStore>,
    runs: Arc<AtomicUsize>,
    user: UserId,
    tenant: TenantId,
}

impl Harness {
    fn new(store: MemoryStore) -> Self {
        Self {
            store: Arc::new(store),
            runs: Arc::new(AtomicUsize::new(0)),
            user: UserId::new(Uuid::new_v4()),
            tenant: TenantId::new(Uuid::new_v4()),
        }
    }

    fn router(&self, status: StatusCode) -> Router {
        let runs = self.runs.clone();
        let created = move |body: Bytes| {
            let runs = runs.clone();
            async move {
                let run = runs.fetch_add(1, Ordering::SeqCst) + 1;
                let mut response =
                    (status, format!("{{\"run\":{run},\"echo\":{}}}", body.len())).into_response();
                response.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json"),
                );
                response.headers_mut().insert(
                    header::LOCATION,
                    HeaderValue::from_static("/api/v1/sessions/s1"),
                );
                response
            }
        };
        let stream_runs = self.runs.clone();
        let streamed = move || {
            let runs = stream_runs.clone();
            async move {
                runs.fetch_add(1, Ordering::SeqCst);
                (
                    [(header::CONTENT_TYPE, "text/event-stream")],
                    "event: turn.text.appended\ndata: {\"text\":\"hi\"}\n\nevent: turn.finished\ndata: {}\n\n",
                )
            }
        };
        let purge_runs = self.runs.clone();
        let purged = move || {
            let runs = purge_runs.clone();
            async move {
                runs.fetch_add(1, Ordering::SeqCst);
                StatusCode::OK
            }
        };
        let store: Arc<dyn IdempotencyStore> = self.store.clone();
        let auth = AuthContext::for_test(self.tenant, self.user);
        Router::new()
            .route(SESSIONS, post(created))
            .route("/api/v1/sessions/{sessionId}/turns", post(streamed))
            .route("/api/v1/sealed-content/purges", post(purged))
            .route_layer(axum::middleware::from_fn(move |request, next| {
                honour_with(store.clone(), request, next)
            }))
            .route_layer(axum::middleware::from_fn(
                move |mut request: Request, next: Next| {
                    let auth = auth.clone();
                    async move {
                        request.extensions_mut().insert(auth);
                        next.run(request).await
                    }
                },
            ))
    }

    fn runs(&self) -> usize {
        self.runs.load(Ordering::SeqCst)
    }
}

fn post_to(path: &str, key: Option<&str>, body: &'static str) -> axum::http::Request<Body> {
    let builder = axum::http::Request::post(path).header(header::CONTENT_TYPE, "application/json");
    let builder = match key {
        Some(key) => builder.header(IDEMPOTENCY_KEY_HEADER, key),
        None => builder,
    };
    builder
        .body(Body::from(body))
        .unwrap_or_else(|_| axum::http::Request::new(Body::empty()))
}

async fn text(response: Response) -> Result<String, Box<dyn std::error::Error>> {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await?;
    Ok(String::from_utf8(bytes.to_vec())?)
}

fn code(response: &Response) -> Option<&str> {
    response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
}

#[tokio::test]
async fn without_a_key_every_request_runs() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    for _ in 0..2 {
        let response = harness
            .router(StatusCode::CREATED)
            .oneshot(post_to(SESSIONS, None, "{}"))
            .await?;
        assert_eq!(response.status(), StatusCode::CREATED);
    }
    assert_eq!(harness.runs(), 2);
    Ok(())
}

#[tokio::test]
async fn a_malformed_key_is_invalid_input() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let response = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some("short"), "{}"))
        .await?;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(harness.runs(), 0);
    Ok(())
}

#[tokio::test]
async fn a_replay_answers_200_with_the_original_body_and_location() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let first = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), r#"{"title":"a"}"#))
        .await?;
    assert_eq!(first.status(), StatusCode::CREATED);
    let first_body = text(first).await?;
    let replayed = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), r#"{"title":"a"}"#))
        .await?;
    assert_eq!(replayed.status(), StatusCode::OK);
    assert_eq!(
        replayed.headers().get(header::LOCATION),
        Some(&HeaderValue::from_static("/api/v1/sessions/s1"))
    );
    assert_eq!(
        replayed.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("application/json"))
    );
    assert_eq!(text(replayed).await?, first_body);
    assert_eq!(harness.runs(), 1);
    Ok(())
}

#[tokio::test]
async fn the_same_key_with_another_body_is_refused_as_reused() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), r#"{"title":"a"}"#))
        .await?;
    let reused = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), r#"{"title":"b"}"#))
        .await?;
    assert_eq!(reused.status(), StatusCode::CONFLICT);
    assert_eq!(code(&reused), Some("idempotency_key_reused"));
    assert_eq!(harness.runs(), 1);
    Ok(())
}

#[tokio::test]
async fn a_replay_while_the_first_request_runs_is_asked_to_retry() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let auth = AuthContext::for_test(harness.tenant, harness.user);
    harness.store.slots.lock().map_err(|_| "lock")?.insert(
        store_key(&auth, KEY),
        Slot {
            fingerprint: fingerprint("POST", SESSIONS, b"{}", None),
            reply: None,
        },
    );
    let response = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), "{}"))
        .await?;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(code(&response), Some("idempotency_key_in_progress"));
    assert_eq!(
        response.headers().get(header::RETRY_AFTER),
        Some(&HeaderValue::from_static("1"))
    );
    assert_eq!(harness.runs(), 0);
    Ok(())
}

#[tokio::test]
async fn a_refused_request_keeps_nothing_under_its_key() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let refused = harness
        .router(StatusCode::UNPROCESSABLE_ENTITY)
        .oneshot(post_to(SESSIONS, Some(KEY), "{}"))
        .await?;
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(harness.store.slots.lock().map_err(|_| "lock")?.is_empty());
    let retried = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), "{}"))
        .await?;
    assert_eq!(retried.status(), StatusCode::CREATED);
    assert_eq!(harness.runs(), 2);
    Ok(())
}

#[tokio::test]
async fn a_turn_stream_is_kept_once_it_ends_and_replayed_as_the_same_stream() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let path = "/api/v1/sessions/s1/turns";
    let first = harness
        .router(StatusCode::OK)
        .oneshot(post_to(path, Some(KEY), r#"{"model":"m"}"#))
        .await?;
    let first_body = text(first).await?;
    tokio::task::yield_now().await;
    let replayed = harness
        .router(StatusCode::OK)
        .oneshot(post_to(path, Some(KEY), r#"{"model":"m"}"#))
        .await?;
    assert_eq!(replayed.status(), StatusCode::OK);
    assert_eq!(
        replayed.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("text/event-stream"))
    );
    assert_eq!(text(replayed).await?, first_body);
    assert_eq!(harness.runs(), 1);
    Ok(())
}

#[tokio::test]
async fn a_stream_dropped_before_its_end_releases_the_key() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let response = harness
        .router(StatusCode::OK)
        .oneshot(post_to("/api/v1/sessions/s1/turns", Some(KEY), "{}"))
        .await?;
    drop(response);
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    assert!(harness.store.slots.lock().map_err(|_| "lock")?.is_empty());
    Ok(())
}

#[tokio::test]
async fn keys_are_scoped_to_the_principal() -> TestResult {
    let first = Harness::new(MemoryStore::default());
    let second = Harness::new(MemoryStore::default());
    assert_ne!(
        store_key(&AuthContext::for_test(first.tenant, first.user), KEY),
        store_key(&AuthContext::for_test(second.tenant, second.user), KEY)
    );
    Ok(())
}

#[tokio::test]
async fn an_unreachable_store_is_a_retryable_503() -> TestResult {
    let harness = Harness::new(MemoryStore {
        unavailable: true,
        ..MemoryStore::default()
    });
    let response = harness
        .router(StatusCode::CREATED)
        .oneshot(post_to(SESSIONS, Some(KEY), "{}"))
        .await?;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(response.headers().get(header::RETRY_AFTER).is_some());
    assert_eq!(harness.runs(), 0);
    Ok(())
}

#[tokio::test]
async fn a_route_that_takes_no_key_ignores_it() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    for _ in 0..2 {
        let response = harness
            .router(StatusCode::CREATED)
            .oneshot(post_to("/api/v1/sealed-content/purges", Some(KEY), "{}"))
            .await?;
        assert_eq!(response.status(), StatusCode::OK);
    }
    assert_eq!(harness.runs(), 2);
    assert!(harness.store.slots.lock().map_err(|_| "lock")?.is_empty());
    Ok(())
}

#[test]
fn an_oversized_reply_is_not_kept() {
    let mut recording = Recording {
        store: Arc::new(MemoryStore::default()),
        key: String::from("k"),
        fingerprint: String::from("f"),
        content_type: None,
        location: None,
        body: Vec::new(),
        overflowed: false,
        finished: true,
    };
    recording.take(&Bytes::from(vec![0u8; MAX_RECORDED_BYTES]));
    assert!(!recording.overflowed);
    recording.take(&Bytes::from_static(b"x"));
    assert!(recording.overflowed);
    assert!(recording.body.is_empty());
}

#[tokio::test]
async fn a_keyed_body_over_the_limit_is_413_payload_too_large() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let request = axum::http::Request::post(SESSIONS)
        .header(header::CONTENT_TYPE, "application/json")
        .header(IDEMPOTENCY_KEY_HEADER, KEY)
        .body(Body::from(vec![b' '; MAX_REQUEST_BYTES + 1]))?;
    let response = harness.router(StatusCode::CREATED).oneshot(request).await?;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(code(&response), Some("payload_too_large"));
    assert_eq!(harness.runs(), 0);
    Ok(())
}

#[tokio::test]
async fn a_keyed_body_that_cannot_be_read_is_400_invalid_request() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let failing = futures::stream::iter([Err::<Bytes, std::io::Error>(std::io::Error::other(
        "transport detail",
    ))]);
    let request = axum::http::Request::post(SESSIONS)
        .header(header::CONTENT_TYPE, "application/json")
        .header(IDEMPOTENCY_KEY_HEADER, KEY)
        .body(Body::from_stream(failing))?;
    let response = harness.router(StatusCode::CREATED).oneshot(request).await?;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(code(&response), Some("invalid_request"));
    assert!(!text(response).await?.contains("transport detail"));
    assert_eq!(harness.runs(), 0);
    Ok(())
}

#[tokio::test]
async fn a_turn_key_cannot_replay_an_assistant_id_into_a_legacy_stream() -> TestResult {
    let harness = Harness::new(MemoryStore::default());
    let path = "/api/v1/sessions/s1/turns";
    let mut request = post_to(path, Some(KEY), r#"{"model":"m"}"#);
    request.headers_mut().insert(
        header::ACCEPT,
        HeaderValue::from_static("text/event-stream; assistant-message-id=1"),
    );
    let response = harness.router(StatusCode::OK).oneshot(request).await?;
    let _ = text(response).await?;
    let legacy = harness
        .router(StatusCode::OK)
        .oneshot(post_to(path, Some(KEY), r#"{"model":"m"}"#))
        .await?;
    assert_eq!(code(&legacy), Some("idempotency_key_reused"));
    assert_eq!(harness.runs(), 1);
    Ok(())
}
