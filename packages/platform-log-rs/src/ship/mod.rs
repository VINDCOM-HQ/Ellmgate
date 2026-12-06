mod batch;
mod ids;
mod layer;
mod queue;
mod record;
mod retry;
mod worker;

use std::collections::VecDeque;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use tracing::level_filters::LevelFilter;

pub use ids::uuid_v7;
pub use layer::ShipLayer;
pub use queue::{BoundedQueue, BATCH_ENVELOPE_BYTES};
pub use record::{
    attribute_bytes, build_record, fits_limits, is_denied_key, now_rfc3339, record_bytes,
    truncate_bytes, RawEvent, ShippedLog, MAX_ATTRIBUTES, MAX_ATTRIBUTE_BYTES,
    MAX_ATTRIBUTE_KEY_BYTES, MAX_ATTRIBUTE_STRING_BYTES, MAX_BATCH_BYTES, MAX_ENTRIES,
    MAX_MESSAGE_BYTES, MAX_REQUEST_ID_BYTES, MAX_SERVICE_BYTES, MAX_SESSION_ID_BYTES,
    MAX_TIMESTAMP_BYTES, MAX_TRACE_ID_BYTES,
};
pub use retry::{
    backoff_delay, jittered, parse_http_date, parse_retry_after, MAX_BACKOFF, MAX_RETRY_AFTER,
};
pub use worker::{classify, Class};

pub const CLIENT_HEADER: &str = ellmgate_engine_api::version::CLIENT_HEADER;
pub const REQUEST_ID_HEADER: &str = ellmgate_engine_api::request_id::REQUEST_ID_HEADER;
pub const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";
pub const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
pub const IN_PROGRESS_CODE: &str = "idempotency_key_in_progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefusalVerdict {
    Refused,
    Revoked,
}

pub type RefusalFuture = Pin<Box<dyn Future<Output = RefusalVerdict> + Send>>;
pub type RefusalHandler = Box<dyn FnOnce(reqwest::Response) -> RefusalFuture + Send>;
pub type ProofHeaders = Vec<(String, String)>;

pub struct Proof {
    pub headers: ProofHeaders,
    pub on_refusal: Option<RefusalHandler>,
}

impl fmt::Debug for Proof {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Proof")
            .field("headers", &self.headers.len())
            .field("on_refusal", &self.on_refusal.is_some())
            .finish()
    }
}

pub type BearerProvider = Arc<dyn Fn() -> Option<secrecy::SecretString> + Send + Sync>;
pub type ProofFuture = Pin<Box<dyn Future<Output = Option<Proof>> + Send>>;
pub type ProofProvider = Arc<dyn Fn(secrecy::SecretString) -> ProofFuture + Send + Sync>;
pub type ClientSetup = Arc<dyn Fn(reqwest::ClientBuilder) -> reqwest::ClientBuilder + Send + Sync>;

#[derive(Clone)]
pub struct Destination {
    pub endpoint: String,
    pub service: String,
    pub client: String,
    pub bearer: BearerProvider,
    pub proof: Option<ProofProvider>,
}

impl fmt::Debug for Destination {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Destination")
            .field("endpoint", &self.endpoint)
            .field("service", &self.service)
            .field("client", &self.client)
            .finish_non_exhaustive()
    }
}

#[derive(Clone)]
pub struct ShipperOptions {
    pub capacity: usize,
    pub batch_size: usize,
    pub flush_interval: Duration,
    pub request_timeout: Duration,
    pub min_level: LevelFilter,
    pub client_setup: Option<ClientSetup>,
}

impl fmt::Debug for ShipperOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ShipperOptions")
            .field("capacity", &self.capacity)
            .field("batch_size", &self.batch_size)
            .field("flush_interval", &self.flush_interval)
            .field("request_timeout", &self.request_timeout)
            .field("min_level", &self.min_level)
            .field("client_setup", &self.client_setup.is_some())
            .finish()
    }
}

impl Default for ShipperOptions {
    fn default() -> Self {
        Self {
            capacity: 5000,
            batch_size: MAX_ENTRIES,
            flush_interval: Duration::from_secs(5),
            request_timeout: Duration::from_secs(10),
            min_level: LevelFilter::INFO,
            client_setup: None,
        }
    }
}

pub fn parse_level(raw: Option<&str>) -> LevelFilter {
    match raw
        .map(|value| value.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("error") => LevelFilter::ERROR,
        Some("warn") | Some("warning") => LevelFilter::WARN,
        Some("debug") => LevelFilter::DEBUG,
        Some("trace") => LevelFilter::TRACE,
        _ => LevelFilter::INFO,
    }
}

pub(crate) struct Inner {
    pub(crate) options: ShipperOptions,
    pub(crate) queue: Mutex<BoundedQueue>,
    pub(crate) pending: Mutex<VecDeque<batch::Batch>>,
    pub(crate) dropped: AtomicU64,
    pub(crate) enabled: AtomicBool,
    pub(crate) destination: RwLock<Option<Destination>>,
    pub(crate) wake: tokio::sync::Notify,
}

#[derive(Clone)]
pub struct LogShipper {
    pub(crate) inner: Arc<Inner>,
}

impl fmt::Debug for LogShipper {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("LogShipper")
            .field("enabled", &self.is_enabled())
            .field("dropped", &self.dropped())
            .finish_non_exhaustive()
    }
}

impl LogShipper {
    pub fn new(options: ShipperOptions) -> Self {
        let capacity = options.capacity;
        Self {
            inner: Arc::new(Inner {
                options,
                queue: Mutex::new(BoundedQueue::new(capacity)),
                pending: Mutex::new(VecDeque::new()),
                dropped: AtomicU64::new(0),
                enabled: AtomicBool::new(false),
                destination: RwLock::new(None),
                wake: tokio::sync::Notify::new(),
            }),
        }
    }

    pub fn layer(&self) -> ShipLayer {
        ShipLayer::new(self.clone())
    }

    pub fn configure(&self, destination: Option<Destination>) {
        let enabled = destination.is_some();
        if let Ok(mut slot) = self.inner.destination.write() {
            *slot = destination;
        }
        self.inner.enabled.store(enabled, Ordering::Release);
        if !enabled {
            if let Ok(mut queue) = self.inner.queue.lock() {
                queue.clear();
            }
            if let Ok(mut pending) = self.inner.pending.lock() {
                pending.clear();
            }
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.inner.enabled.load(Ordering::Acquire)
    }

    pub fn dropped(&self) -> u64 {
        self.inner.dropped.load(Ordering::Relaxed)
    }

    pub fn batch_size(&self) -> usize {
        self.inner.options.batch_size.clamp(1, MAX_ENTRIES)
    }

    pub fn queued(&self) -> usize {
        let queued = self
            .inner
            .queue
            .lock()
            .map(|queue| queue.len())
            .unwrap_or(0);
        let pending: usize = self
            .inner
            .pending
            .lock()
            .map(|pending| pending.iter().map(batch::Batch::len).sum())
            .unwrap_or(0);
        queued + pending
    }

    pub(crate) fn destination(&self) -> Option<Destination> {
        self.inner
            .destination
            .read()
            .ok()
            .and_then(|slot| slot.clone())
    }

    pub(crate) fn service(&self) -> Option<String> {
        self.inner
            .destination
            .read()
            .ok()
            .and_then(|slot| slot.as_ref().map(|destination| destination.service.clone()))
    }

    pub(crate) fn add_dropped(&self, count: u64) {
        if count > 0 {
            self.inner.dropped.fetch_add(count, Ordering::Relaxed);
        }
    }

    pub fn enqueue(&self, record: ShippedLog) {
        if !self.is_enabled() {
            return;
        }
        let (dropped, full) = match self.inner.queue.lock() {
            Ok(mut queue) => {
                let dropped = queue.push(record);
                (dropped, queue.len() >= self.batch_size())
            }
            Err(_) => (1, false),
        };
        self.add_dropped(dropped);
        if full {
            self.inner.wake.notify_one();
        }
    }

    pub async fn flush(&self, limit: Duration) -> bool {
        if !self.is_enabled() {
            return true;
        }
        let Some(client) = worker::build_client(self) else {
            return false;
        };
        let outcome = tokio::time::timeout(limit, worker::flush(self, &client)).await;
        matches!(outcome, Ok(worker::Pause::Idle)) && self.queued() == 0
    }

    pub fn spawn_worker(&self) -> tokio::task::JoinHandle<()> {
        tokio::spawn(worker::run(self.clone()))
    }
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
