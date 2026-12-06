use std::borrow::Borrow;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hash, Hasher, RandomState};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalEvent, DeviceRefusalOutcome,
    DeviceRefusalReason, MAX_REFUSAL_EVENT_COUNT,
};

pub const AGGREGATION_WINDOW: Duration = Duration::from_secs(600);
pub const SHARDS: usize = 16;
const SWEEP_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct Occurrence {
    pub user_id: uuid::Uuid,
    pub reason: DeviceRefusalReason,
    pub outcome: DeviceRefusalOutcome,
    pub enrollment_id: Option<uuid::Uuid>,
    pub user_key_id: Option<uuid::Uuid>,
    pub client: Option<DeviceRefusalClient>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClientRef<'a> {
    pub issuer: DeviceClientIssuer,
    pub client_id: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OccurrenceRef<'a> {
    pub user_id: uuid::Uuid,
    pub reason: DeviceRefusalReason,
    pub outcome: DeviceRefusalOutcome,
    pub enrollment_id: Option<uuid::Uuid>,
    pub user_key_id: Option<uuid::Uuid>,
    pub client: Option<ClientRef<'a>>,
}

impl Occurrence {
    #[must_use]
    pub fn view(&self) -> OccurrenceRef<'_> {
        OccurrenceRef {
            user_id: self.user_id,
            reason: self.reason,
            outcome: self.outcome,
            enrollment_id: self.enrollment_id,
            user_key_id: self.user_key_id,
            client: self.client.as_ref().map(|client| ClientRef {
                issuer: client.issuer,
                client_id: &client.client_id,
            }),
        }
    }
}

impl OccurrenceRef<'_> {
    #[must_use]
    pub fn to_occurrence(self) -> Occurrence {
        Occurrence {
            user_id: self.user_id,
            reason: self.reason,
            outcome: self.outcome,
            enrollment_id: self.enrollment_id,
            user_key_id: self.user_key_id,
            client: self.client.map(|client| DeviceRefusalClient {
                issuer: client.issuer,
                client_id: client.client_id.to_string(),
            }),
        }
    }
}

impl<'a> From<&'a Occurrence> for OccurrenceRef<'a> {
    fn from(occurrence: &'a Occurrence) -> Self {
        occurrence.view()
    }
}

impl PartialEq for Occurrence {
    fn eq(&self, other: &Self) -> bool {
        self.view() == other.view()
    }
}

impl Eq for Occurrence {}

impl Hash for Occurrence {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.view().hash(state);
    }
}

trait Keyed {
    fn key(&self) -> OccurrenceRef<'_>;
}

impl Keyed for Occurrence {
    fn key(&self) -> OccurrenceRef<'_> {
        self.view()
    }
}

impl Keyed for OccurrenceRef<'_> {
    fn key(&self) -> OccurrenceRef<'_> {
        *self
    }
}

impl<'a> Borrow<dyn Keyed + 'a> for Occurrence {
    fn borrow(&self) -> &(dyn Keyed + 'a) {
        self
    }
}

impl Hash for dyn Keyed + '_ {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}

impl PartialEq for dyn Keyed + '_ {
    fn eq(&self, other: &Self) -> bool {
        self.key() == other.key()
    }
}

impl Eq for dyn Keyed + '_ {}

#[must_use]
pub fn format_instant(seconds: u64) -> Option<String> {
    i64::try_from(seconds)
        .ok()
        .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

pub(super) fn event(
    key: OccurrenceRef<'_>,
    first: u64,
    count: u32,
    last: Option<u64>,
) -> Option<DeviceRefusalEvent> {
    let occurred_at = format_instant(first)?;
    let last_occurred_at = match last {
        Some(last) => Some(format_instant(last)?),
        None => None,
    };
    let owned = key.to_occurrence();
    Some(DeviceRefusalEvent {
        user_id: owned.user_id,
        reason: owned.reason,
        enrollment_id: owned.enrollment_id,
        user_key_id: owned.user_key_id,
        occurred_at,
        outcome: owned.outcome,
        client: owned.client,
        count,
        last_occurred_at,
    })
}

pub(super) struct Window {
    opened: Instant,
    pub(super) pending: u32,
    pub(super) first_pending: u64,
    pub(super) last_pending: u64,
}

impl Window {
    const fn opened(now: Instant) -> Self {
        Self {
            opened: now,
            pending: 0,
            first_pending: 0,
            last_pending: 0,
        }
    }

    fn expired(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.opened) >= AGGREGATION_WINDOW
    }

    fn count(&mut self, at: u64) {
        if self.pending == 0 {
            self.first_pending = at;
        }
        self.pending = self.pending.saturating_add(1).min(MAX_REFUSAL_EVENT_COUNT);
        self.last_pending = self.last_pending.max(at);
    }

    fn tail(&self, key: OccurrenceRef<'_>) -> Option<DeviceRefusalEvent> {
        (self.pending > 0)
            .then(|| {
                event(
                    key,
                    self.first_pending,
                    self.pending,
                    Some(self.last_pending.max(self.first_pending)),
                )
            })
            .flatten()
    }
}

pub(super) enum Admission {
    Opened(Vec<DeviceRefusalEvent>),
    Counted(Vec<DeviceRefusalEvent>),
    Full(Vec<DeviceRefusalEvent>),
}

#[derive(Default)]
struct Shard {
    open: HashMap<Occurrence, Window>,
}

impl Shard {
    fn take_expired(&mut self, now: Instant, tails: &mut Vec<DeviceRefusalEvent>) -> usize {
        let before = self.open.len();
        self.open.retain(|key, window| {
            if !window.expired(now) {
                return true;
            }
            tails.extend(window.tail(key.view()));
            false
        });
        before - self.open.len()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) struct Windows {
    shards: Box<[Mutex<Shard>]>,
    hasher: RandomState,
    open: AtomicUsize,
    max: usize,
    last_sweep: Mutex<Option<Instant>>,
}

impl Windows {
    pub(super) fn new(max: usize) -> Self {
        Self {
            shards: (0..SHARDS).map(|_| Mutex::new(Shard::default())).collect(),
            hasher: RandomState::new(),
            open: AtomicUsize::new(0),
            max,
            last_sweep: Mutex::new(None),
        }
    }

    pub(super) fn open_windows(&self) -> usize {
        self.open.load(Ordering::Acquire)
    }

    fn shard_for(&self, key: OccurrenceRef<'_>) -> &Mutex<Shard> {
        let shards = self.shards.len().max(1);
        let index = usize::try_from(self.hasher.hash_one(key) % (shards as u64)).unwrap_or(0);
        &self.shards[index.min(shards - 1)]
    }

    fn reserve(&self) -> bool {
        let mut open = self.open.load(Ordering::Acquire);
        while open < self.max {
            match self.open.compare_exchange_weak(
                open,
                open + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return true,
                Err(current) => open = current,
            }
        }
        false
    }

    fn release(&self, removed: usize) {
        if removed > 0 {
            self.open.fetch_sub(removed, Ordering::AcqRel);
        }
    }

    fn attempt(
        &self,
        key: OccurrenceRef<'_>,
        at: u64,
        now: Instant,
        mut tails: Vec<DeviceRefusalEvent>,
    ) -> Result<Admission, Vec<DeviceRefusalEvent>> {
        let mut shard = lock(self.shard_for(key));
        if let Some(window) = shard.open.get_mut(&key as &dyn Keyed) {
            if !window.expired(now) {
                window.count(at);
                return Ok(Admission::Counted(tails));
            }
            tails.extend(window.tail(key));
            *window = Window::opened(now);
            return Ok(Admission::Opened(tails));
        }
        if !self.reserve() {
            return Err(tails);
        }
        shard.open.insert(key.to_occurrence(), Window::opened(now));
        Ok(Admission::Opened(tails))
    }

    pub(super) fn admit(&self, key: OccurrenceRef<'_>, at: u64, now: Instant) -> Admission {
        match self.attempt(key, at, now, Vec::new()) {
            Ok(admission) => admission,
            Err(mut tails) => {
                tails.extend(self.sweep_if_due(now));
                self.attempt(key, at, now, tails)
                    .unwrap_or_else(Admission::Full)
            }
        }
    }

    fn sweep_if_due(&self, now: Instant) -> Vec<DeviceRefusalEvent> {
        let due = {
            let mut last = lock(&self.last_sweep);
            let due = last.is_none_or(|at| now.saturating_duration_since(at) >= SWEEP_INTERVAL);
            if due {
                *last = Some(now);
            }
            due
        };
        if due { self.sweep(now) } else { Vec::new() }
    }

    pub(super) fn take_expired(&self, now: Instant) -> Vec<DeviceRefusalEvent> {
        *lock(&self.last_sweep) = Some(now);
        self.sweep(now)
    }

    fn sweep(&self, now: Instant) -> Vec<DeviceRefusalEvent> {
        let mut tails = Vec::new();
        for shard in &self.shards {
            let removed = lock(shard).take_expired(now, &mut tails);
            self.release(removed);
        }
        tails
    }

    pub(super) fn take_all(&self) -> Vec<DeviceRefusalEvent> {
        let mut tails = Vec::new();
        for shard in &self.shards {
            let mut shard = lock(shard);
            let removed = shard.open.len();
            tails.extend(
                shard
                    .open
                    .drain()
                    .filter_map(|(key, window)| window.tail(key.view())),
            );
            drop(shard);
            self.release(removed);
        }
        tails
    }

    #[cfg(test)]
    pub(super) fn with_window(&self, key: OccurrenceRef<'_>, change: impl FnOnce(&mut Window)) {
        if let Some(window) = lock(self.shard_for(key)).open.get_mut(&key as &dyn Keyed) {
            change(window);
        }
    }
}
