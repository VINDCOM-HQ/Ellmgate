use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use gateway_core::device_heartbeat::DeviceAuditHeartbeat;
use gateway_core::device_refusal::DeviceRefusalEvent;
use tokio::sync::mpsc;
use tokio::sync::mpsc::error::TryRecvError;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::audit_windows::{Admission, Windows, event};
use super::metrics;
use crate::admin::AdminClient;
use crate::device_policy::PolicyMode;
use crate::error::Result;

pub use super::audit_stats::{
    AuditIdentity, AuditStats, DropCause, HeartbeatCounts, HeartbeatLedger, build_heartbeat,
};
pub use super::audit_windows::{
    AGGREGATION_WINDOW, ClientRef, Occurrence, OccurrenceRef, SHARDS, format_instant,
};

pub const QUEUE_CAPACITY: usize = 1024;
pub const MAX_BATCH: usize = 100;
pub const DEFAULT_MAX_WINDOWS: usize = 10_000;
pub const MIN_MAX_WINDOWS: usize = 100;
pub const MAX_MAX_WINDOWS: usize = 1_000_000;
pub const HEARTBEAT_INTERVAL: Duration = AGGREGATION_WINDOW;
const FLUSH_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recorded {
    Queued,
    Aggregated,
    Dropped,
    Disabled,
}

#[derive(Clone)]
pub struct RefusalAudit {
    sender: Option<mpsc::Sender<DeviceRefusalEvent>>,
    windows: Arc<Windows>,
    stats: Arc<AuditStats>,
}

pub struct AuditQueue {
    receiver: mpsc::Receiver<DeviceRefusalEvent>,
    windows: Arc<Windows>,
    stats: Arc<AuditStats>,
    identity: AuditIdentity,
}

impl AuditQueue {
    pub fn try_recv(&mut self) -> std::result::Result<DeviceRefusalEvent, TryRecvError> {
        self.receiver.try_recv()
    }

    #[must_use]
    pub fn drain_expired(&self, now: Instant) -> Vec<DeviceRefusalEvent> {
        self.windows.take_expired(now)
    }

    #[must_use]
    pub fn drain_all(&self) -> Vec<DeviceRefusalEvent> {
        self.windows.take_all()
    }

    #[must_use]
    pub fn open_windows(&self) -> usize {
        self.windows.open_windows()
    }

    #[must_use]
    pub fn counts(&self) -> HeartbeatCounts {
        self.stats.snapshot()
    }

    #[must_use]
    pub fn counts_handle(&self) -> Arc<AuditStats> {
        Arc::clone(&self.stats)
    }

    #[must_use]
    pub fn with_identity(self, identity: AuditIdentity) -> Self {
        Self { identity, ..self }
    }
}

#[async_trait]
pub trait RefusalSink: Send + Sync {
    async fn post(&self, events: &[DeviceRefusalEvent]) -> Result<()>;
    async fn heartbeat(&self, heartbeat: &DeviceAuditHeartbeat) -> Result<()>;
}

pub struct AdminRefusalSink(pub Arc<dyn AdminClient>);

#[async_trait]
impl RefusalSink for AdminRefusalSink {
    async fn post(&self, events: &[DeviceRefusalEvent]) -> Result<()> {
        self.0.post_device_refusals(events).await
    }

    async fn heartbeat(&self, heartbeat: &DeviceAuditHeartbeat) -> Result<()> {
        self.0.post_device_heartbeat(heartbeat).await
    }
}

fn requests_in(events: &[DeviceRefusalEvent]) -> u64 {
    events.iter().map(|event| u64::from(event.count)).sum()
}

impl RefusalAudit {
    #[must_use]
    pub fn disabled() -> Self {
        Self {
            sender: None,
            windows: Arc::new(Windows::new(0)),
            stats: Arc::new(AuditStats::default()),
        }
    }

    #[must_use]
    pub fn channel(capacity: usize) -> (Self, AuditQueue) {
        Self::channel_with(capacity, DEFAULT_MAX_WINDOWS)
    }

    #[must_use]
    pub fn channel_with(capacity: usize, max_windows: usize) -> (Self, AuditQueue) {
        let (sender, receiver) = mpsc::channel(capacity.max(1));
        let windows = Arc::new(Windows::new(max_windows));
        let stats = Arc::new(AuditStats::default());
        let audit = Self {
            sender: Some(sender),
            windows: Arc::clone(&windows),
            stats: Arc::clone(&stats),
        };
        let queue = AuditQueue {
            receiver,
            windows,
            stats,
            identity: AuditIdentity::of_this_process(),
        };
        (audit, queue)
    }

    pub fn evaluated(&self, mode: PolicyMode) {
        if self.sender.is_some() {
            self.stats.evaluated(mode);
        }
    }

    fn enqueue(
        &self,
        sender: &mpsc::Sender<DeviceRefusalEvent>,
        event: DeviceRefusalEvent,
    ) -> bool {
        let requests = u64::from(event.count);
        if sender.try_send(event).is_ok() {
            return true;
        }
        self.stats.dropped(DropCause::QueueFull, 1, requests);
        false
    }

    pub fn record<'a>(
        &self,
        occurrence: impl Into<OccurrenceRef<'a>>,
        at_seconds: u64,
        now: Instant,
    ) -> Recorded {
        let Some(sender) = &self.sender else {
            return Recorded::Disabled;
        };
        let occurrence = occurrence.into();
        self.stats.audited(occurrence.outcome);
        let (tails, opened) = match self.windows.admit(occurrence, at_seconds, now) {
            Admission::Counted(tails) => {
                for tail in tails {
                    self.enqueue(sender, tail);
                }
                metrics::audit_aggregated();
                return Recorded::Aggregated;
            }
            Admission::Opened(tails) => (tails, true),
            Admission::Full(tails) => (tails, false),
        };
        for tail in tails {
            self.enqueue(sender, tail);
        }
        if !opened {
            self.stats.dropped(DropCause::WindowCap, 1, 1);
            return Recorded::Dropped;
        }
        let Some(first) = event(occurrence, at_seconds, 1, None) else {
            self.stats.dropped(DropCause::DeliveryFailed, 1, 1);
            return Recorded::Dropped;
        };
        if self.enqueue(sender, first) {
            Recorded::Queued
        } else {
            Recorded::Dropped
        }
    }
}

async fn flush(sink: &dyn RefusalSink, stats: &AuditStats, batch: &mut Vec<DeviceRefusalEvent>) {
    for chunk in batch.chunks(MAX_BATCH) {
        if sink.post(chunk).await.is_err() {
            let records = u64::try_from(chunk.len()).unwrap_or(u64::MAX);
            stats.dropped(DropCause::DeliveryFailed, records, requests_in(chunk));
            tracing::warn!(
                event = "device_refusal_audit",
                count = chunk.len(),
                "device refusal audit records could not be delivered to the admin console"
            );
        }
    }
    batch.clear();
}

async fn beat(
    sink: &dyn RefusalSink,
    stats: &AuditStats,
    identity: &AuditIdentity,
    ledger: &mut HeartbeatLedger,
) {
    let current = stats.snapshot();
    let now = crate::clock::unix_now();
    let (delta, since) = ledger.pending(current);
    let Some(heartbeat) = build_heartbeat(identity, delta, since, now) else {
        tracing::warn!(
            event = "device_refusal_heartbeat",
            "the gateway instance id cannot be reported, so no heartbeat was sent"
        );
        return;
    };
    if sink.heartbeat(&heartbeat).await.is_ok() {
        ledger.confirm(current, now);
    } else {
        tracing::warn!(
            event = "device_refusal_heartbeat",
            "the device refusal heartbeat could not be delivered to the admin console; its counts are carried into the next one"
        );
    }
}

pub async fn deliver(mut queue: AuditQueue, sink: Arc<dyn RefusalSink>, cancel: CancellationToken) {
    let mut batch = Vec::with_capacity(MAX_BATCH);
    let mut ledger = HeartbeatLedger::new(crate::clock::unix_now());
    let mut tick = tokio::time::interval(FLUSH_INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut heartbeat = tokio::time::interval_at(
        tokio::time::Instant::now() + HEARTBEAT_INTERVAL,
        HEARTBEAT_INTERVAL,
    );
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = cancel.cancelled() => break,
            received = queue.receiver.recv() => match received {
                Some(event) => {
                    batch.push(event);
                    if batch.len() >= MAX_BATCH {
                        flush(sink.as_ref(), &queue.stats, &mut batch).await;
                    }
                }
                None => break,
            },
            _ = tick.tick() => {
                batch.extend(queue.drain_expired(Instant::now()));
                flush(sink.as_ref(), &queue.stats, &mut batch).await;
            }
            _ = heartbeat.tick() => {
                batch.extend(queue.drain_expired(Instant::now()));
                flush(sink.as_ref(), &queue.stats, &mut batch).await;
                beat(sink.as_ref(), &queue.stats, &queue.identity, &mut ledger).await;
            }
        }
    }
    while let Ok(event) = queue.receiver.try_recv() {
        batch.push(event);
    }
    batch.extend(queue.drain_all());
    flush(sink.as_ref(), &queue.stats, &mut batch).await;
    beat(sink.as_ref(), &queue.stats, &queue.identity, &mut ledger).await;
}

#[must_use]
pub fn spawn(
    sink: Arc<dyn RefusalSink>,
    cancel: CancellationToken,
    max_windows: usize,
) -> (RefusalAudit, JoinHandle<()>) {
    let (audit, queue) = RefusalAudit::channel_with(QUEUE_CAPACITY, max_windows);
    (audit, tokio::spawn(deliver(queue, sink, cancel)))
}

#[cfg(test)]
#[path = "audit_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "audit_evidence_tests.rs"]
mod evidence_tests;
