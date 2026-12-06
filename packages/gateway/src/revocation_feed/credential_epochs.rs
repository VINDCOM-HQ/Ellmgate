use std::collections::{BTreeSet, HashMap};

use crate::error::{GatewayError, TokenRejection};

use super::store::RevocationStore;

pub const MAX_CREDENTIAL_EPOCHS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presented {
    Console {
        version: Option<u64>,
        issued_at: Option<i64>,
    },
    IssuedAt {
        issued_at: Option<i64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialEpochState {
    NotConsumed,
    AwaitingFirstSync,
    Stale,
    Enforced,
}

impl CredentialEpochState {
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::NotConsumed => "not_consumed",
            Self::AwaitingFirstSync => "awaiting_first_sync",
            Self::Stale => "stale",
            Self::Enforced => "enforced",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CredentialChange {
    pub version: u64,
    pub valid_after: Option<i64>,
    pub changed_at: i64,
}

#[derive(Debug, Clone, Copy)]
struct Kept {
    change: CredentialChange,
    expires: i64,
}

#[derive(Debug, Clone, Copy)]
struct Floor {
    changed_at: i64,
    expires: i64,
}

#[derive(Debug)]
pub(crate) struct CredentialEpochs {
    entries: HashMap<uuid::Uuid, Kept>,
    by_change: BTreeSet<(i64, uuid::Uuid)>,
    limit: usize,
    evictions: u64,
    floor: Option<Floor>,
}

impl Default for CredentialEpochs {
    fn default() -> Self {
        Self::with_limit(MAX_CREDENTIAL_EPOCHS)
    }
}

fn newest(left: Option<i64>, right: Option<i64>) -> Option<i64> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.max(right)),
        (left, right) => left.or(right),
    }
}

impl CredentialEpochs {
    pub(crate) fn with_limit(limit: usize) -> Self {
        Self {
            entries: HashMap::new(),
            by_change: BTreeSet::new(),
            limit: limit.max(1),
            evictions: 0,
            floor: None,
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn evictions(&self) -> u64 {
        self.evictions
    }

    pub(crate) fn earliest_expiry(&self) -> Option<i64> {
        self.entries
            .values()
            .map(|kept| kept.expires)
            .chain(self.floor.map(|floor| floor.expires))
            .min()
    }

    pub(crate) fn eviction_floor(&self, now: i64) -> Option<i64> {
        self.floor
            .filter(|floor| floor.expires > now)
            .map(|floor| floor.changed_at)
    }

    fn raise_floor(&mut self, changed_at: i64, expires: i64) {
        self.floor = Some(self.floor.map_or(
            Floor {
                changed_at,
                expires,
            },
            |floor| Floor {
                changed_at: floor.changed_at.max(changed_at),
                expires: floor.expires.max(expires),
            },
        ));
    }

    pub(crate) fn prune(&mut self, now: i64) {
        if self.floor.is_some_and(|floor| floor.expires <= now) {
            self.floor = None;
        }
        let by_change = &mut self.by_change;
        self.entries.retain(|user, kept| {
            let live = kept.expires > now;
            if !live {
                by_change.remove(&(kept.change.changed_at, *user));
            }
            live
        });
    }

    fn merge(&mut self, user: uuid::Uuid, change: CredentialChange, expires: i64) -> bool {
        let Some(kept) = self.entries.get_mut(&user) else {
            return false;
        };
        let merged = CredentialChange {
            version: kept.change.version.max(change.version),
            valid_after: newest(kept.change.valid_after, change.valid_after),
            changed_at: kept.change.changed_at.max(change.changed_at),
        };
        if merged.changed_at != kept.change.changed_at {
            self.by_change.remove(&(kept.change.changed_at, user));
            self.by_change.insert((merged.changed_at, user));
        }
        kept.change = merged;
        kept.expires = kept.expires.max(expires);
        true
    }

    fn make_room(&mut self, incoming: &CredentialChange, expires: i64, now: i64) -> bool {
        if self.entries.len() < self.limit {
            return true;
        }
        self.prune(now);
        if self.entries.len() < self.limit {
            return true;
        }
        let Some((oldest, victim)) = self.by_change.first().copied() else {
            return true;
        };
        if incoming.changed_at <= oldest {
            self.raise_floor(incoming.changed_at, expires);
            return false;
        }
        self.by_change.remove(&(oldest, victim));
        if let Some(evicted) = self.entries.remove(&victim) {
            self.raise_floor(evicted.change.changed_at, evicted.expires);
        }
        self.evictions = self.evictions.saturating_add(1);
        metrics::evicted();
        true
    }

    pub(crate) fn insert(
        &mut self,
        user: uuid::Uuid,
        change: CredentialChange,
        expires: i64,
        now: i64,
    ) {
        if self.merge(user, change, expires) || !self.make_room(&change, expires, now) {
            return;
        }
        self.by_change.insert((change.changed_at, user));
        self.entries.insert(user, Kept { change, expires });
    }

    pub(crate) fn refuses(&self, user: uuid::Uuid, presented: Presented, now: i64) -> bool {
        let Some(kept) = self.entries.get(&user).filter(|kept| kept.expires > now) else {
            return self.below_floor(presented, now);
        };
        match presented {
            Presented::Console { version, .. } => {
                version.is_none_or(|presented| presented < kept.change.version)
            }
            Presented::IssuedAt { issued_at } => kept
                .change
                .valid_after
                .is_some_and(|epoch| issued_at.is_none_or(|issued_at| issued_at < epoch)),
        }
    }
}

impl CredentialEpochs {
    fn below_floor(&self, presented: Presented, now: i64) -> bool {
        let Some(floor) = self.eviction_floor(now) else {
            return false;
        };
        let (Presented::Console { issued_at, .. } | Presented::IssuedAt { issued_at }) = presented;
        issued_at.is_none_or(|issued_at| issued_at <= floor)
    }
}

pub fn admit(
    store: &RevocationStore,
    user: uuid::Uuid,
    presented: Presented,
    now_seconds: u64,
) -> Result<(), GatewayError> {
    if store.credentials_refused(user, presented, now_seconds) {
        metrics::refused();
        tracing::info!(
            event = "credential_epoch",
            token = match presented {
                Presented::Console { .. } => "console",
                Presented::IssuedAt { .. } => "issued_at",
            },
            "a bearer issued before the user's last credential change was refused"
        );
        return Err(GatewayError::TokenRejected(
            TokenRejection::ReauthenticationRequired,
        ));
    }
    Ok(())
}

pub mod metrics {
    use std::fmt::Write as _;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::CredentialEpochState;
    use crate::revocation_feed::store::RevocationStore;

    static REFUSALS: AtomicU64 = AtomicU64::new(0);
    static EVICTIONS: AtomicU64 = AtomicU64::new(0);
    static ENTRIES: AtomicU64 = AtomicU64::new(0);
    static ENFORCED: AtomicU64 = AtomicU64::new(0);
    static FLOOR: AtomicU64 = AtomicU64::new(0);

    pub(super) fn refused() {
        REFUSALS.fetch_add(1, Ordering::Relaxed);
    }

    pub(super) fn evicted() {
        EVICTIONS.fetch_add(1, Ordering::Relaxed);
    }

    #[must_use]
    pub fn refusal_count() -> u64 {
        REFUSALS.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn floor_gauge(floor: Option<i64>) -> u64 {
        floor
            .and_then(|floor| u64::try_from(floor).ok())
            .unwrap_or(0)
    }

    pub fn observe(store: &RevocationStore, now_seconds: u64) {
        FLOOR.store(
            floor_gauge(store.credential_epoch_eviction_floor(now_seconds)),
            Ordering::Relaxed,
        );
        ENTRIES.store(
            u64::try_from(store.credential_epoch_count()).unwrap_or(u64::MAX),
            Ordering::Relaxed,
        );
        let enforced = store.credential_epoch_state(now_seconds) == CredentialEpochState::Enforced;
        ENFORCED.store(u64::from(enforced), Ordering::Relaxed);
    }

    #[must_use]
    pub fn render() -> String {
        let mut text = String::new();
        for (name, kind, value) in [
            (
                "gateway_credential_epoch_refusals_total",
                "counter",
                &REFUSALS,
            ),
            (
                "gateway_credential_epoch_evictions_total",
                "counter",
                &EVICTIONS,
            ),
            ("gateway_credential_epoch_entries", "gauge", &ENTRIES),
            ("gateway_credential_epochs_enforced", "gauge", &ENFORCED),
            (
                "gateway_credential_epoch_eviction_floor_seconds",
                "gauge",
                &FLOOR,
            ),
        ] {
            let _ = write!(
                text,
                "# TYPE {name} {kind}\n{name} {}\n",
                value.load(Ordering::Relaxed)
            );
        }
        text
    }
}

#[cfg(test)]
#[path = "credential_epochs_tests.rs"]
mod tests;
