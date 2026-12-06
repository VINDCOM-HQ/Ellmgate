use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, RwLock};

use super::credential_epochs::{
    CredentialChange, CredentialEpochState, CredentialEpochs, Presented,
};
use super::model::{KeyThumbprint, RevokedEntry};

pub const RETENTION_SECONDS: i64 = 90_000;
pub const STALE_AFTER_SECONDS: u64 = 120;
pub const MAX_ENTRIES: usize = 500_000;

const _: () = assert!(
    RETENTION_SECONDS
        >= crate::auth::MAX_TOKEN_LIFETIME_SECONDS
            + 2 * (crate::auth::CLOCK_SKEW_SECONDS as i64)
            + STALE_AFTER_SECONDS as i64
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedHealth {
    NeverSynced,
    Fresh,
    Stale,
    Overflowed,
}

impl FeedHealth {
    #[must_use]
    pub fn is_stale(self) -> bool {
        self == Self::Stale
    }

    #[must_use]
    pub fn knows_revocations(self) -> bool {
        matches!(self, Self::Fresh | Self::Stale)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RevocationQuery {
    pub enrollment_id: uuid::Uuid,
    pub device_key: KeyThumbprint,
    pub user_key: KeyThumbprint,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BotQuery {
    pub bot_host_id: uuid::Uuid,
    pub key: KeyThumbprint,
    pub user_id: uuid::Uuid,
    pub epoch: u64,
    pub issued_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BotRefusal {
    HostRevoked,
    KeyRevoked,
    UserOffboarded,
    StaleEpoch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Applied {
    pub applied: usize,
    pub overflowed: bool,
}

#[derive(Debug, Default)]
struct State {
    enrollments: HashMap<uuid::Uuid, i64>,
    device_keys: HashMap<KeyThumbprint, i64>,
    user_keys: HashMap<KeyThumbprint, i64>,
    maks: HashMap<KeyThumbprint, i64>,
    bot_hosts: HashMap<uuid::Uuid, i64>,
    bot_keys: HashMap<KeyThumbprint, i64>,
    offboarded: HashMap<uuid::Uuid, Offboarding>,
    epochs: HashMap<uuid::Uuid, (u64, i64)>,
    credentials: CredentialEpochs,
    earliest_expiry: Option<i64>,
    last_success: Option<u64>,
    overflow: bool,
}

#[derive(Debug, Clone, Copy)]
struct Offboarding {
    revoked_at: i64,
    expires: i64,
}

fn put<K: Hash + Eq>(map: &mut HashMap<K, i64>, key: K, expires: i64) {
    let slot = map.entry(key).or_insert(expires);
    *slot = (*slot).max(expires);
}

fn earliest<K>(map: &HashMap<K, i64>) -> Option<i64> {
    map.values().copied().min()
}

impl State {
    fn len(&self) -> usize {
        self.enrollments.len()
            + self.device_keys.len()
            + self.user_keys.len()
            + self.maks.len()
            + self.bot_hosts.len()
            + self.bot_keys.len()
            + self.offboarded.len()
            + self.epochs.len()
    }

    fn prune_due(&mut self, now: i64) {
        if self.earliest_expiry.is_none_or(|at| at > now) {
            return;
        }
        self.enrollments.retain(|_, expires| *expires > now);
        self.device_keys.retain(|_, expires| *expires > now);
        self.user_keys.retain(|_, expires| *expires > now);
        self.maks.retain(|_, expires| *expires > now);
        self.bot_hosts.retain(|_, expires| *expires > now);
        self.bot_keys.retain(|_, expires| *expires > now);
        self.offboarded.retain(|_, entry| entry.expires > now);
        self.epochs.retain(|_, (_, expires)| *expires > now);
        self.credentials.prune(now);
        self.earliest_expiry = [
            earliest(&self.enrollments),
            earliest(&self.device_keys),
            earliest(&self.user_keys),
            earliest(&self.maks),
            earliest(&self.bot_hosts),
            earliest(&self.bot_keys),
            self.offboarded.values().map(|entry| entry.expires).min(),
            self.epochs.values().map(|(_, expires)| *expires).min(),
            self.credentials.earliest_expiry(),
        ]
        .into_iter()
        .flatten()
        .min();
    }

    fn new_keys(&self, entry: &RevokedEntry) -> usize {
        match entry {
            RevokedEntry::Enrollment {
                enrollment_id,
                device_key_thumbprint,
                mak_thumbprint,
                ..
            } => {
                usize::from(!self.enrollments.contains_key(enrollment_id))
                    + usize::from(!self.device_keys.contains_key(device_key_thumbprint))
                    + mak_thumbprint.map_or(0, |mak| usize::from(!self.maks.contains_key(&mak)))
            }
            RevokedEntry::UserKey {
                user_key_thumbprint,
                ..
            } => usize::from(!self.user_keys.contains_key(user_key_thumbprint)),
            RevokedEntry::BotHost { bot_host_id, .. } => {
                usize::from(!self.bot_hosts.contains_key(bot_host_id))
            }
            RevokedEntry::BotKey { key_thumbprint, .. } => {
                usize::from(!self.bot_keys.contains_key(key_thumbprint))
            }
            RevokedEntry::BotEpoch { bot_host_id, .. } => {
                usize::from(!self.epochs.contains_key(bot_host_id))
            }
            RevokedEntry::UserOffboarded { user_id, .. } => {
                usize::from(!self.offboarded.contains_key(user_id))
            }
            RevokedEntry::UserCredentials { .. } => 0,
        }
    }

    fn insert(&mut self, entry: &RevokedEntry, expires: i64, now: i64) {
        match entry {
            RevokedEntry::Enrollment {
                enrollment_id,
                device_key_thumbprint,
                mak_thumbprint,
                ..
            } => {
                put(&mut self.enrollments, *enrollment_id, expires);
                put(&mut self.device_keys, *device_key_thumbprint, expires);
                if let Some(mak) = mak_thumbprint {
                    put(&mut self.maks, *mak, expires);
                }
            }
            RevokedEntry::UserKey {
                user_key_thumbprint,
                ..
            } => put(&mut self.user_keys, *user_key_thumbprint, expires),
            RevokedEntry::BotHost { bot_host_id, .. } => {
                put(&mut self.bot_hosts, *bot_host_id, expires)
            }
            RevokedEntry::BotKey { key_thumbprint, .. } => {
                put(&mut self.bot_keys, *key_thumbprint, expires)
            }
            RevokedEntry::UserOffboarded {
                user_id,
                revoked_at,
            } => {
                let slot = self.offboarded.entry(*user_id).or_insert(Offboarding {
                    revoked_at: *revoked_at,
                    expires,
                });
                slot.revoked_at = slot.revoked_at.max(*revoked_at);
                slot.expires = slot.expires.max(expires);
            }
            RevokedEntry::UserCredentials {
                user_id,
                credential_version,
                tokens_valid_after,
                revoked_at,
            } => self.credentials.insert(
                *user_id,
                CredentialChange {
                    version: *credential_version,
                    valid_after: *tokens_valid_after,
                    changed_at: *revoked_at,
                },
                expires,
                now,
            ),
            RevokedEntry::BotEpoch {
                bot_host_id, epoch, ..
            } => {
                let slot = self.epochs.entry(*bot_host_id).or_insert((*epoch, expires));
                if *epoch > slot.0 {
                    *slot = (*epoch, expires);
                } else if *epoch == slot.0 {
                    slot.1 = slot.1.max(expires);
                }
            }
        }
        self.earliest_expiry = Some(self.earliest_expiry.map_or(expires, |at| at.min(expires)));
    }
}

#[derive(Clone, Debug, Default)]
pub struct RevocationStore {
    state: Arc<RwLock<State>>,
}

fn seconds(now_seconds: u64) -> i64 {
    i64::try_from(now_seconds).unwrap_or(i64::MAX)
}

impl RevocationStore {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn write<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        match self.state.write() {
            Ok(mut state) => change(&mut state),
            Err(poisoned) => change(&mut poisoned.into_inner()),
        }
    }

    fn read<T>(&self, inspect: impl FnOnce(&State) -> T) -> T {
        match self.state.read() {
            Ok(state) => inspect(&state),
            Err(poisoned) => inspect(&poisoned.into_inner()),
        }
    }

    pub fn apply(&self, entries: &[RevokedEntry], now_seconds: u64) -> Applied {
        let now = seconds(now_seconds);
        self.write(|state| {
            state.prune_due(now);
            let mut result = Applied::default();
            for entry in entries {
                let expires = entry.revoked_at().saturating_add(RETENTION_SECONDS);
                if expires <= now {
                    continue;
                }
                if state.len() + state.new_keys(entry) > MAX_ENTRIES {
                    if !state.overflow {
                        tracing::warn!(
                            event = "revocation_feed",
                            outcome = "overflowed",
                            "the revocation set is full; device checks answer 503 until a full resync fits"
                        );
                    }
                    state.overflow = true;
                    result.overflowed = true;
                    continue;
                }
                state.insert(entry, expires, now);
                result.applied += 1;
            }
            result
        })
    }

    pub fn mark_synced(&self, now_seconds: u64) {
        self.write(|state| state.last_success = Some(now_seconds));
    }

    pub fn clear_overflow(&self) {
        self.write(|state| state.overflow = false);
    }

    #[must_use]
    pub fn health(&self, now_seconds: u64) -> FeedHealth {
        self.read(|state| match state.last_success {
            _ if state.overflow => FeedHealth::Overflowed,
            None => FeedHealth::NeverSynced,
            Some(at) if now_seconds.saturating_sub(at) > STALE_AFTER_SECONDS => FeedHealth::Stale,
            Some(_) => FeedHealth::Fresh,
        })
    }

    #[must_use]
    pub fn has_synced(&self) -> bool {
        self.read(|state| state.last_success.is_some())
    }

    #[must_use]
    pub fn entry_count(&self) -> usize {
        self.read(State::len)
    }

    #[must_use]
    pub fn credential_epoch_count(&self) -> usize {
        self.read(|state| state.credentials.len())
    }

    #[must_use]
    pub fn credential_epoch_evictions(&self) -> u64 {
        self.read(|state| state.credentials.evictions())
    }

    #[must_use]
    pub fn credential_epoch_eviction_floor(&self, now_seconds: u64) -> Option<i64> {
        let now = seconds(now_seconds);
        self.read(|state| state.credentials.eviction_floor(now))
    }

    #[must_use]
    pub fn credential_epoch_state(&self, now_seconds: u64) -> CredentialEpochState {
        self.read(|state| match state.last_success {
            None => CredentialEpochState::AwaitingFirstSync,
            Some(at) if now_seconds.saturating_sub(at) > STALE_AFTER_SECONDS => {
                CredentialEpochState::Stale
            }
            Some(_) => CredentialEpochState::Enforced,
        })
    }

    #[must_use]
    pub fn credentials_refused(
        &self,
        user: uuid::Uuid,
        presented: Presented,
        now_seconds: u64,
    ) -> bool {
        let now = seconds(now_seconds);
        self.read(|state| state.credentials.refuses(user, presented, now))
    }

    #[must_use]
    pub fn is_revoked(&self, query: &RevocationQuery, now_seconds: u64) -> bool {
        let now = seconds(now_seconds);
        self.read(|state| {
            state
                .enrollments
                .get(&query.enrollment_id)
                .is_some_and(|expires| *expires > now)
                || state
                    .device_keys
                    .get(&query.device_key)
                    .is_some_and(|expires| *expires > now)
                || state
                    .user_keys
                    .get(&query.user_key)
                    .is_some_and(|expires| *expires > now)
        })
    }

    #[must_use]
    pub fn bot_refusal(&self, query: &BotQuery, now_seconds: u64) -> Option<BotRefusal> {
        let now = seconds(now_seconds);
        let live = |expires: &i64| *expires > now;
        self.read(|state| {
            if state.bot_hosts.get(&query.bot_host_id).is_some_and(live) {
                return Some(BotRefusal::HostRevoked);
            }
            if state.bot_keys.get(&query.key).is_some_and(live) {
                return Some(BotRefusal::KeyRevoked);
            }
            if state
                .offboarded
                .get(&query.user_id)
                .is_some_and(|entry| live(&entry.expires) && query.issued_at <= entry.revoked_at)
            {
                return Some(BotRefusal::UserOffboarded);
            }
            state
                .epochs
                .get(&query.bot_host_id)
                .filter(|(newest, expires)| *expires > now && query.epoch < *newest)
                .map(|_| BotRefusal::StaleEpoch)
        })
    }

    #[cfg(test)]
    pub(crate) fn with_credential_epoch_limit(limit: usize) -> Self {
        let store = Self::new();
        store.write(|state| state.credentials = CredentialEpochs::with_limit(limit));
        store
    }

    #[cfg(test)]
    pub(crate) fn reset_for_test(&self) {
        self.write(|state| *state = State::default());
    }
}

#[cfg(test)]
impl RevocationQuery {
    pub(crate) fn for_test(enrollment_id: &str, device_key: &str, user_key: &str) -> Self {
        use super::model::{test_thumbprint, test_uuid};
        Self {
            enrollment_id: test_uuid(enrollment_id),
            device_key: test_thumbprint(device_key),
            user_key: test_thumbprint(user_key),
        }
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
