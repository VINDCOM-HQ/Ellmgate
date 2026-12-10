use std::collections::VecDeque;
use std::future::Future;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ellmgate_client::{AuditDelivery, Client};
use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::client_audit::{
    ClientAuditEvent, ClientAuditEventBatch, ClientAuditKind, ClientAuditReason,
    MAX_CLIENT_AUDIT_EVENTS,
};
use tokio::sync::Notify;

pub(crate) const QUEUE_CAPACITY: usize = 256;
pub(crate) const MAX_ATTEMPTS: u32 = 5;
const FIRST_RETRY: Duration = Duration::from_secs(2);
const MIN_RETRY: Duration = Duration::from_secs(1);
pub(crate) const MAX_RETRY: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sent {
    Delivered,
    Refused,
    GaveUp,
}

pub(crate) fn event(kind: ClientAuditKind, reason: Option<&str>, now_ms: u64) -> ClientAuditEvent {
    ClientAuditEvent {
        kind,
        occurred_at: Timestamp::from_millis(now_ms),
        reason: reason.and_then(|code| ClientAuditReason::parse(code).ok()),
    }
}

pub(crate) fn retry_delay(attempt: u32, asked: Option<Duration>) -> Duration {
    let backoff = FIRST_RETRY.saturating_mul(2u32.saturating_pow(attempt.saturating_sub(1)));
    asked
        .map_or(backoff, |asked| asked.max(MIN_RETRY))
        .min(MAX_RETRY)
}

#[derive(Default)]
pub(crate) struct Queue {
    events: VecDeque<ClientAuditEvent>,
}

impl Queue {
    pub(crate) fn push(&mut self, event: ClientAuditEvent) -> bool {
        let full = self.events.len() >= QUEUE_CAPACITY;
        if full {
            self.events.pop_front();
        }
        self.events.push_back(event);
        !full
    }

    pub(crate) fn len(&self) -> usize {
        self.events.len()
    }

    pub(crate) fn next_batch(&mut self) -> Option<ClientAuditEventBatch> {
        let take = self.events.len().min(MAX_CLIENT_AUDIT_EVENTS);
        (take > 0).then(|| ClientAuditEventBatch {
            events: self.events.drain(..take).collect(),
        })
    }
}

pub(crate) trait Sink {
    fn send(&mut self, batch: &ClientAuditEventBatch)
    -> impl Future<Output = AuditDelivery> + Send;

    fn pause(&mut self, delay: Duration) -> impl Future<Output = ()> + Send;
}

struct Engine<'a>(&'a Client);

impl Sink for Engine<'_> {
    fn send(
        &mut self,
        batch: &ClientAuditEventBatch,
    ) -> impl Future<Output = AuditDelivery> + Send {
        self.0.record_audit_events(batch)
    }

    fn pause(&mut self, delay: Duration) -> impl Future<Output = ()> + Send {
        tokio::time::sleep(delay)
    }
}

pub(crate) async fn deliver(batch: &ClientAuditEventBatch, sink: &mut impl Sink) -> Sent {
    for attempt in 1..=MAX_ATTEMPTS {
        match sink.send(batch).await {
            AuditDelivery::Delivered => return Sent::Delivered,
            AuditDelivery::Refused => return Sent::Refused,
            AuditDelivery::Retry(asked) if attempt < MAX_ATTEMPTS => {
                sink.pause(retry_delay(attempt, asked)).await;
            }
            AuditDelivery::Retry(_) => {}
        }
    }
    Sent::GaveUp
}

fn report(sent: Sent, events: usize) {
    match sent {
        Sent::Delivered => {}
        Sent::Refused => tracing::warn!(
            events,
            "the engine refused audit events from this app; they were dropped"
        ),
        Sent::GaveUp => tracing::warn!(
            events,
            "audit events could not be handed to the engine and were dropped"
        ),
    }
}

#[derive(Default)]
pub(crate) struct Outbox {
    queue: Mutex<Queue>,
    in_flight: Mutex<usize>,
    wake: Notify,
    settled: Notify,
    started: OnceLock<()>,
}

struct InFlight<'a>(&'a Outbox);

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        let mut count = self
            .0
            .in_flight
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *count = count.saturating_sub(1);
        drop(count);
        self.0.settled.notify_waiters();
    }
}

impl Outbox {
    pub(crate) fn push(&self, event: ClientAuditEvent) -> bool {
        let kept_all = self
            .queue
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(event);
        self.wake.notify_one();
        kept_all
    }

    pub(crate) fn snapshot(&self) -> (usize, usize) {
        let queue = self.queue.lock().unwrap_or_else(PoisonError::into_inner);
        let in_flight = *self
            .in_flight
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        (queue.len(), in_flight)
    }

    fn begin(&self) -> Option<(ClientAuditEventBatch, InFlight<'_>)> {
        let mut queue = self.queue.lock().unwrap_or_else(PoisonError::into_inner);
        let batch = queue.next_batch()?;
        *self
            .in_flight
            .lock()
            .unwrap_or_else(PoisonError::into_inner) += 1;
        drop(queue);
        Some((batch, InFlight(self)))
    }

    async fn send_next(&self, sink: &mut impl Sink) -> bool {
        let Some((batch, _in_flight)) = self.begin() else {
            return false;
        };
        report(deliver(&batch, sink).await, batch.events.len());
        true
    }

    pub(crate) async fn run(&self, sink: &mut impl Sink) {
        loop {
            if !self.send_next(sink).await {
                self.wake.notified().await;
            }
        }
    }

    pub(crate) async fn drain(&self, sink: &mut impl Sink) {
        loop {
            if self.send_next(sink).await {
                continue;
            }
            let settled = self.settled.notified();
            tokio::pin!(settled);
            settled.as_mut().enable();
            match self.snapshot() {
                (0, 0) => return,
                (_, 0) => continue,
                _ => settled.await,
            }
        }
    }
}

fn outbox() -> &'static Outbox {
    static OUTBOX: OnceLock<Outbox> = OnceLock::new();
    OUTBOX.get_or_init(Outbox::default)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

pub(crate) fn record(kind: ClientAuditKind, reason: Option<&str>) {
    if !outbox().push(event(kind, reason, now_ms())) {
        tracing::warn!("the audit outbox is full; the oldest audit event was dropped");
    }
}

async fn run(client: Client) {
    outbox().run(&mut Engine(&client)).await;
}

pub(crate) fn start(client: &Client) {
    if outbox().started.set(()).is_ok() {
        tokio::spawn(run(client.clone()));
    }
}

pub(crate) async fn flush(client: &Client, limit: Duration) {
    let drained = tokio::time::timeout(limit, outbox().drain(&mut Engine(client))).await;
    if drained.is_err() {
        tracing::warn!("audit events were still being handed to the engine at exit");
    }
}

#[cfg(test)]
#[path = "audit_outbox_tests.rs"]
mod tests;
