use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::admin::{AdminClient, WebAccessEvent};
use crate::error::GatewayError;
use crate::ids::TenantId;
use crate::web::event_host::with_recordable_host;

pub const EVENT_QUEUE_CAPACITY: usize = 10_000;
pub const EVENT_BATCH_MAX: usize = 100;
pub const EVENT_FLUSH_INTERVAL: Duration = Duration::from_secs(2);
const DROP_WARNING_EVERY: u64 = 1000;

#[async_trait]
pub trait WebEventSink: Send + Sync {
    fn identity(&self) -> usize;

    async fn deliver(
        &self,
        tenant: TenantId,
        events: Vec<WebAccessEvent>,
    ) -> Result<(), GatewayError>;
}

pub struct AdminEventSink(pub Arc<dyn AdminClient>);

#[async_trait]
impl WebEventSink for AdminEventSink {
    fn identity(&self) -> usize {
        Arc::as_ptr(&self.0).cast::<()>() as usize
    }

    async fn deliver(
        &self,
        tenant: TenantId,
        events: Vec<WebAccessEvent>,
    ) -> Result<(), GatewayError> {
        self.0.post_web_access_events(tenant, &events).await
    }
}

pub struct QueuedWebEvent {
    pub sink: Arc<dyn WebEventSink>,
    pub tenant: TenantId,
    pub event: WebAccessEvent,
}

pub struct WebEventQueue {
    sender: Mutex<Option<mpsc::Sender<QueuedWebEvent>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
    dropped: AtomicU64,
}

impl WebEventQueue {
    pub fn start(capacity: usize, batch_max: usize, flush_every: Duration) -> Self {
        let (sender, receiver) = mpsc::channel(capacity.max(1));
        let worker = tokio::spawn(run_worker(receiver, batch_max.max(1), flush_every));
        Self {
            sender: Mutex::new(Some(sender)),
            worker: Mutex::new(Some(worker)),
            dropped: AtomicU64::new(0),
        }
    }

    pub fn is_running(&self) -> bool {
        self.sender
            .lock()
            .ok()
            .is_some_and(|slot| slot.as_ref().is_some_and(|sender| !sender.is_closed()))
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    fn note_dropped(&self) {
        let dropped = self.dropped.fetch_add(1, Ordering::Relaxed) + 1;
        if dropped == 1 || dropped.is_multiple_of(DROP_WARNING_EVERY) {
            tracing::warn!(
                dropped,
                "web access event queue is full or closed; dropping audit events"
            );
        }
    }

    pub fn submit(&self, item: QueuedWebEvent) {
        let item = QueuedWebEvent {
            event: with_recordable_host(item.event),
            ..item
        };
        let sent = self.sender.lock().ok().is_some_and(|slot| {
            slot.as_ref()
                .is_some_and(|sender| sender.try_send(item).is_ok())
        });
        if !sent {
            self.note_dropped();
        }
    }

    pub async fn close(&self, limit: Duration) -> bool {
        let sender = self.sender.lock().ok().and_then(|mut slot| slot.take());
        drop(sender);
        let worker = self.worker.lock().ok().and_then(|mut slot| slot.take());
        match worker {
            Some(handle) => tokio::time::timeout(limit, handle).await.is_ok(),
            None => true,
        }
    }
}

pub type EventBatch = (Arc<dyn WebEventSink>, TenantId, Vec<WebAccessEvent>);

pub fn group_batches(pending: Vec<QueuedWebEvent>, batch_max: usize) -> Vec<EventBatch> {
    let mut groups: Vec<EventBatch> = Vec::new();
    for item in pending {
        let identity = item.sink.identity();
        let slot = groups.iter_mut().find(|(sink, tenant, events)| {
            *tenant == item.tenant && sink.identity() == identity && events.len() < batch_max
        });
        match slot {
            Some((_, _, events)) => events.push(item.event),
            None => groups.push((item.sink, item.tenant, vec![item.event])),
        }
    }
    groups
}

async fn flush(pending: &mut Vec<QueuedWebEvent>, batch_max: usize) {
    if pending.is_empty() {
        return;
    }
    let drained = std::mem::take(pending);
    for (sink, tenant, events) in group_batches(drained, batch_max) {
        let count = events.len();
        if let Err(error) = sink.deliver(tenant, events).await {
            tracing::warn!(error = %error, count, "web access events could not be delivered");
        }
    }
}

async fn run_worker(
    mut receiver: mpsc::Receiver<QueuedWebEvent>,
    batch_max: usize,
    flush_every: Duration,
) {
    let mut ticker =
        tokio::time::interval_at(tokio::time::Instant::now() + flush_every, flush_every);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Vec<QueuedWebEvent> = Vec::new();
    loop {
        tokio::select! {
            received = receiver.recv() => match received {
                Some(item) => {
                    pending.push(item);
                    if pending.len() >= batch_max {
                        flush(&mut pending, batch_max).await;
                    }
                }
                None => {
                    flush(&mut pending, batch_max).await;
                    return;
                }
            },
            _ = ticker.tick() => flush(&mut pending, batch_max).await,
        }
    }
}

static QUEUE: Mutex<Option<Arc<WebEventQueue>>> = Mutex::new(None);
static SHUT_DOWN: AtomicBool = AtomicBool::new(false);

fn running_queue() -> Option<Arc<WebEventQueue>> {
    if SHUT_DOWN.load(Ordering::Acquire) {
        return None;
    }
    tokio::runtime::Handle::try_current().ok()?;
    let mut slot = QUEUE.lock().ok()?;
    if let Some(queue) = slot.as_ref().filter(|queue| queue.is_running()) {
        return Some(queue.clone());
    }
    let queue = Arc::new(WebEventQueue::start(
        EVENT_QUEUE_CAPACITY,
        EVENT_BATCH_MAX,
        EVENT_FLUSH_INTERVAL,
    ));
    *slot = Some(queue.clone());
    Some(queue)
}

pub async fn shutdown(limit: Duration) {
    SHUT_DOWN.store(true, Ordering::Release);
    let queue = QUEUE.lock().ok().and_then(|mut slot| slot.take());
    let Some(queue) = queue else {
        return;
    };
    if queue.close(limit).await {
        tracing::info!("web access events flushed at shutdown");
    } else {
        tracing::warn!(
            seconds = limit.as_secs(),
            "web access events were still being delivered when shutdown gave up waiting"
        );
    }
}

pub fn record(admin: &Arc<dyn AdminClient>, tenant: TenantId, event: WebAccessEvent) {
    let Some(queue) = running_queue() else {
        tracing::warn!("web access event dropped: the gateway is shutting down or has no runtime");
        return;
    };
    queue.submit(QueuedWebEvent {
        sink: Arc::new(AdminEventSink(admin.clone())),
        tenant,
        event,
    });
}

#[cfg(test)]
#[path = "events_tests.rs"]
mod tests;
