use std::collections::HashMap;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::client_audit::{
    ClientAuditCategory, ClientAuditEvent, ClientAuditEventBatch, ClientAuditKind,
    ClientAuditReason, MAX_CLIENT_AUDIT_EVENTS,
};
use tauri::AppHandle;
use tokio::sync::mpsc;

pub(crate) const AUDIT_PATH: &str = "/api/v1/audit-events";
pub(crate) const QUEUE_CAPACITY: usize = 256;
pub(crate) const REPEAT_WINDOW: Duration = Duration::from_secs(60);
pub(crate) const MAX_ATTEMPTS: u32 = 5;
const FIRST_RETRY: Duration = Duration::from_secs(2);
const MAX_RETRY: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Delivery {
    Delivered,
    Retry,
    Refused,
}

pub(crate) fn classify(status: Option<u16>) -> Delivery {
    match status {
        Some(202) => Delivery::Delivered,
        Some(408 | 429) | None => Delivery::Retry,
        Some(400..=499) => Delivery::Refused,
        Some(_) => Delivery::Retry,
    }
}

pub(crate) fn retry_delay(attempt: u32) -> Duration {
    FIRST_RETRY
        .saturating_mul(2u32.saturating_pow(attempt.saturating_sub(1)))
        .min(MAX_RETRY)
}

pub(crate) fn event(kind: ClientAuditKind, reason: Option<&str>, now_ms: u64) -> ClientAuditEvent {
    ClientAuditEvent {
        kind,
        occurred_at: Timestamp::from_millis(now_ms),
        reason: reason.and_then(|code| ClientAuditReason::parse(code).ok()),
    }
}

#[derive(Default)]
pub(crate) struct RepeatFilter {
    seen: HashMap<(ClientAuditKind, Option<ClientAuditReason>), Instant>,
}

impl RepeatFilter {
    pub(crate) fn admits(&mut self, event: &ClientAuditEvent, now: Instant) -> bool {
        if event.kind.category() == ClientAuditCategory::Auth {
            return true;
        }
        self.seen
            .retain(|_, seen| now.saturating_duration_since(*seen) < REPEAT_WINDOW);
        let key = (event.kind, event.reason.clone());
        if self.seen.contains_key(&key) {
            return false;
        }
        self.seen.insert(key, now);
        true
    }
}

struct Outbox {
    sender: mpsc::Sender<ClientAuditEvent>,
    receiver: Mutex<Option<mpsc::Receiver<ClientAuditEvent>>>,
    repeats: Mutex<RepeatFilter>,
}

fn outbox() -> &'static Outbox {
    static OUTBOX: OnceLock<Outbox> = OnceLock::new();
    OUTBOX.get_or_init(|| {
        let (sender, receiver) = mpsc::channel(QUEUE_CAPACITY);
        Outbox {
            sender,
            receiver: Mutex::new(Some(receiver)),
            repeats: Mutex::new(RepeatFilter::default()),
        }
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

pub(crate) fn record(kind: ClientAuditKind, reason: Option<&str>) -> bool {
    let event = event(kind, reason, now_ms());
    let outbox = outbox();
    let admitted = outbox
        .repeats
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .admits(&event, Instant::now());
    if !admitted {
        return true;
    }
    if outbox.sender.try_send(event).is_ok() {
        return true;
    }
    tracing::warn!("the audit outbox is full; an audit event was not recorded");
    false
}

pub(crate) fn drain_batch(
    first: ClientAuditEvent,
    receiver: &mut mpsc::Receiver<ClientAuditEvent>,
) -> ClientAuditEventBatch {
    let mut events = vec![first];
    while events.len() < MAX_CLIENT_AUDIT_EVENTS {
        match receiver.try_recv() {
            Ok(next) => events.push(next),
            Err(_) => break,
        }
    }
    ClientAuditEventBatch { events }
}

async fn send(app: &AppHandle, batch: &ClientAuditEventBatch) -> Option<u16> {
    let endpoint = crate::enrollment::ready_endpoint(app).await.ok()?;
    let client = crate::enrollment::engine_client().ok()?;
    let body = serde_json::to_vec(batch).ok()?;
    let response = endpoint
        .request(&client, reqwest::Method::POST, AUDIT_PATH)
        .ok()?
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await
        .ok()?;
    Some(response.status().as_u16())
}

async fn deliver(app: &AppHandle, batch: ClientAuditEventBatch) {
    for attempt in 1..=MAX_ATTEMPTS {
        match classify(send(app, &batch).await) {
            Delivery::Delivered => return,
            Delivery::Refused => {
                tracing::warn!(
                    events = batch.events.len(),
                    "the engine refused audit events from this app; they were dropped"
                );
                return;
            }
            Delivery::Retry => tokio::time::sleep(retry_delay(attempt)).await,
        }
    }
    tracing::warn!(
        events = batch.events.len(),
        "audit events could not be handed to the engine and were dropped"
    );
}

async fn run(app: AppHandle, mut receiver: mpsc::Receiver<ClientAuditEvent>) {
    while let Some(first) = receiver.recv().await {
        let batch = drain_batch(first, &mut receiver);
        deliver(&app, batch).await;
    }
}

pub(crate) fn start(app: &AppHandle) {
    let receiver = outbox()
        .receiver
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    if let Some(receiver) = receiver {
        tauri::async_runtime::spawn(run(app.clone(), receiver));
    }
}

#[cfg(test)]
#[path = "engine_audit_tests.rs"]
mod tests;
