use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tokio::sync::{Notify, watch};

use super::signature::TrustAnchor;

pub const UNKNOWN_SIGNER_REFRESH_INTERVAL: Duration = Duration::from_secs(1);
pub const UNKNOWN_SIGNER_REFRESH_WAIT: Duration = Duration::from_secs(5);
pub const MAX_UNKNOWN_SIGNER_WAITERS: usize = 16;
pub const REFUSED_TOKEN_REFRESH_INTERVAL: Duration = Duration::from_secs(1);
pub const REFUSED_TOKEN_REFRESH_WAIT: Duration = Duration::from_secs(5);
pub const MAX_REFUSED_TOKEN_WAITERS: usize = 16;

#[derive(Clone, Debug)]
pub struct AnchorSnapshot {
    pub generation: u64,
    pub anchor: Arc<TrustAnchor>,
    pub announced: Arc<BTreeSet<String>>,
}

#[derive(Debug, Default)]
struct AnchorState {
    current: Option<AnchorSnapshot>,
    next_generation: u64,
}

#[derive(Debug)]
struct RefreshSignal {
    attached: AtomicBool,
    requested: Notify,
    finished: watch::Sender<u64>,
    last_request: Mutex<Option<(Instant, u64)>>,
    waiters: AtomicUsize,
    token_waiters: AtomicUsize,
}

impl Default for RefreshSignal {
    fn default() -> Self {
        Self {
            attached: AtomicBool::new(false),
            requested: Notify::new(),
            finished: watch::Sender::new(0),
            last_request: Mutex::new(None),
            waiters: AtomicUsize::new(0),
            token_waiters: AtomicUsize::new(0),
        }
    }
}

struct WaiterSlot<'a>(&'a AtomicUsize);

impl Drop for WaiterSlot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

enum RefreshTicket {
    Wait(u64),
    Skip,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Waited {
    Detached,
    Skipped,
    Crowded,
    Refreshed,
    TimedOut,
}

fn waiter_slot(waiters: &AtomicUsize, max_waiters: usize) -> Option<WaiterSlot<'_>> {
    waiters
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
            (count < max_waiters).then_some(count + 1)
        })
        .ok()
        .map(|_| WaiterSlot(waiters))
}

impl RefreshSignal {
    fn ticket(&self, now: Instant, interval: Duration) -> RefreshTicket {
        let finished = *self.finished.borrow();
        let mut last = match self.last_request.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        match *last {
            Some((at, seen)) if now.saturating_duration_since(at) < interval => {
                if finished > seen {
                    RefreshTicket::Skip
                } else {
                    RefreshTicket::Wait(seen)
                }
            }
            _ => {
                *last = Some((now, finished));
                self.requested.notify_one();
                RefreshTicket::Wait(finished)
            }
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct ConsoleAnchor {
    state: Arc<RwLock<AnchorState>>,
    refresh: Arc<RefreshSignal>,
}

impl ConsoleAnchor {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn attach_refresher(&self) {
        self.refresh.attached.store(true, Ordering::SeqCst);
    }

    pub async fn refresh_requested(&self) {
        self.refresh.requested.notified().await;
    }

    pub fn sync_finished(&self) {
        self.refresh.finished.send_modify(|count| *count += 1);
    }

    pub async fn refreshed_for_unknown_signer(&self) -> Option<AnchorSnapshot> {
        self.refreshed_within(
            UNKNOWN_SIGNER_REFRESH_INTERVAL,
            UNKNOWN_SIGNER_REFRESH_WAIT,
            MAX_UNKNOWN_SIGNER_WAITERS,
        )
        .await
    }

    pub async fn refreshed_for_refused_token(&self) -> bool {
        let waited = self
            .wait_for_refresh(
                &self.refresh.token_waiters,
                REFUSED_TOKEN_REFRESH_INTERVAL,
                REFUSED_TOKEN_REFRESH_WAIT,
                MAX_REFUSED_TOKEN_WAITERS,
            )
            .await;
        matches!(waited, Waited::Refreshed | Waited::Skipped)
    }

    async fn refreshed_within(
        &self,
        interval: Duration,
        wait: Duration,
        max_waiters: usize,
    ) -> Option<AnchorSnapshot> {
        let waited = self
            .wait_for_refresh(&self.refresh.waiters, interval, wait, max_waiters)
            .await;
        match waited {
            Waited::Detached | Waited::TimedOut => None,
            Waited::Skipped | Waited::Crowded | Waited::Refreshed => self.snapshot(),
        }
    }

    async fn wait_for_refresh(
        &self,
        waiters: &AtomicUsize,
        interval: Duration,
        wait: Duration,
        max_waiters: usize,
    ) -> Waited {
        if !self.refresh.attached.load(Ordering::SeqCst) {
            return Waited::Detached;
        }
        let mut finished = self.refresh.finished.subscribe();
        let RefreshTicket::Wait(seen) = self.refresh.ticket(Instant::now(), interval) else {
            return Waited::Skipped;
        };
        let Some(_slot) = waiter_slot(waiters, max_waiters) else {
            return Waited::Crowded;
        };
        let done = tokio::time::timeout(wait, finished.wait_for(|count| *count > seen)).await;
        match done {
            Ok(Ok(_)) => Waited::Refreshed,
            _ => Waited::TimedOut,
        }
    }

    pub fn publish(&self, anchor: &TrustAnchor, announced: &BTreeSet<String>) {
        if anchor.tenant_id.is_none() {
            return;
        }
        let announced: BTreeSet<String> = announced
            .iter()
            .filter(|kid| !anchor.keys.iter().any(|key| &key.kid == *kid))
            .cloned()
            .collect();
        let mut state = match self.state.write() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let unchanged = state.current.as_ref().is_some_and(|current| {
            current.anchor.as_ref() == anchor && current.announced.as_ref() == &announced
        });
        if unchanged {
            return;
        }
        state.next_generation += 1;
        state.current = Some(AnchorSnapshot {
            generation: state.next_generation,
            anchor: Arc::new(anchor.clone()),
            announced: Arc::new(announced),
        });
    }

    #[must_use]
    pub fn snapshot(&self) -> Option<AnchorSnapshot> {
        match self.state.read() {
            Ok(guard) => guard.current.clone(),
            Err(poisoned) => poisoned.into_inner().current.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trusted_issuers::signature::parse_anchor;

    fn anchor(tenant: Option<&str>) -> TrustAnchor {
        let pinned =
            parse_anchor("k1_AzliGSN_daZPEq63:JUO5L_EJVRFHatyDadtt3JM2ZaEZeN2hQE7hBmypVZ0");
        let pinned = pinned.unwrap_or_else(|| panic!("the test pin parses"));
        TrustAnchor {
            tenant_id: tenant.map(str::to_string),
            ..pinned
        }
    }

    fn kids(values: &[&str]) -> BTreeSet<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn an_anchor_without_a_deployment_is_never_published() {
        let console = ConsoleAnchor::new();
        console.publish(&anchor(None), &kids(&[]));
        assert!(console.snapshot().is_none());
    }

    #[test]
    fn the_anchor_its_announced_kids_and_its_generation_change_together() {
        let console = ConsoleAnchor::new();
        console.publish(&anchor(Some("deployment")), &kids(&["k1_next"]));
        let first = console.snapshot().unwrap_or_else(|| panic!("published"));
        assert_eq!(first.announced.as_ref(), &kids(&["k1_next"]));
        console.publish(&anchor(Some("deployment")), &kids(&["k1_next"]));
        let same = console.snapshot().unwrap_or_else(|| panic!("published"));
        assert_eq!(same.generation, first.generation);
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let changed = console.snapshot().unwrap_or_else(|| panic!("published"));
        assert_eq!(changed.generation, first.generation + 1);
        assert!(changed.announced.is_empty());
    }

    #[tokio::test]
    async fn an_unknown_signer_asks_the_sync_for_a_refresh_and_waits_for_it() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let sync = console.clone();
        let syncer = tokio::spawn(async move {
            sync.refresh_requested().await;
            sync.publish(&anchor(Some("deployment")), &kids(&["k1_promoted"]));
            sync.sync_finished();
        });
        let refreshed = console
            .refreshed_within(
                Duration::from_secs(5),
                Duration::from_secs(5),
                MAX_UNKNOWN_SIGNER_WAITERS,
            )
            .await
            .unwrap_or_else(|| panic!("the refresh finished"));
        assert_eq!(refreshed.announced.as_ref(), &kids(&["k1_promoted"]));
        syncer
            .await
            .unwrap_or_else(|error| panic!("syncer: {error}"));
    }

    #[tokio::test]
    async fn refreshes_for_unknown_signers_are_rate_limited() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let sync = console.clone();
        let syncer = tokio::spawn(async move {
            sync.refresh_requested().await;
            sync.sync_finished();
        });
        let first = console
            .refreshed_within(
                Duration::from_secs(60),
                Duration::from_secs(5),
                MAX_UNKNOWN_SIGNER_WAITERS,
            )
            .await;
        assert!(first.is_some());
        syncer
            .await
            .unwrap_or_else(|error| panic!("syncer: {error}"));
        let first_generation = first.map(|snapshot| snapshot.generation);
        let started = Instant::now();
        let second = console
            .refreshed_within(
                Duration::from_secs(60),
                Duration::from_secs(5),
                MAX_UNKNOWN_SIGNER_WAITERS,
            )
            .await;
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "a second unknown signer inside the interval neither waits nor triggers another console fetch"
        );
        assert_eq!(
            second.map(|snapshot| snapshot.generation),
            first_generation,
            "it is checked again against the anchor the last refresh published"
        );
    }

    #[tokio::test]
    async fn a_refresh_that_never_finishes_gives_up_after_the_wait() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let started = Instant::now();
        let refreshed = console
            .refreshed_within(
                Duration::from_secs(5),
                Duration::from_millis(50),
                MAX_UNKNOWN_SIGNER_WAITERS,
            )
            .await;
        assert!(refreshed.is_none());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn without_a_trust_sync_an_unknown_signer_never_waits() {
        let console = ConsoleAnchor::new();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let started = Instant::now();
        assert!(console.refreshed_for_unknown_signer().await.is_none());
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn waiters_past_the_cap_get_the_current_snapshot_at_once() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let current = console
            .snapshot()
            .map(|snapshot| snapshot.generation)
            .unwrap_or_else(|| panic!("published"));
        let parked: Vec<_> = (0..2)
            .map(|_| {
                let waiter = console.clone();
                tokio::spawn(async move {
                    waiter
                        .refreshed_within(Duration::from_secs(60), Duration::from_millis(800), 2)
                        .await
                })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(console.refresh.waiters.load(Ordering::SeqCst), 2);
        let started = Instant::now();
        let capped = console
            .refreshed_within(Duration::from_secs(60), Duration::from_millis(800), 2)
            .await;
        assert!(
            started.elapsed() < Duration::from_millis(400),
            "a waiter past the cap does not park"
        );
        assert_eq!(
            capped.map(|snapshot| snapshot.generation),
            Some(current),
            "it is checked against the current anchor, so the unknown signer is refused as usual"
        );
        for waiter in parked {
            let outcome = waiter
                .await
                .unwrap_or_else(|error| panic!("waiter: {error}"));
            assert!(
                outcome.is_none(),
                "no refresh finished for the parked waiters"
            );
        }
        assert_eq!(
            console.refresh.waiters.load(Ordering::SeqCst),
            0,
            "a waiter that gives up frees its slot"
        );
    }

    #[tokio::test]
    async fn a_freed_slot_lets_the_next_unknown_signer_wait_for_the_refresh() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let short = console
            .refreshed_within(Duration::from_secs(60), Duration::from_millis(50), 1)
            .await;
        assert!(short.is_none());
        let sync = console.clone();
        let syncer = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            sync.publish(&anchor(Some("deployment")), &kids(&["k1_promoted"]));
            sync.sync_finished();
        });
        let refreshed = console
            .refreshed_within(Duration::from_secs(60), Duration::from_secs(5), 1)
            .await
            .unwrap_or_else(|| panic!("the refresh finished"));
        assert_eq!(refreshed.announced.as_ref(), &kids(&["k1_promoted"]));
        syncer
            .await
            .unwrap_or_else(|error| panic!("syncer: {error}"));
    }

    #[tokio::test]
    async fn refused_tokens_wait_in_their_own_pool_and_are_released_by_the_refresh() {
        let console = ConsoleAnchor::new();
        console.attach_refresher();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let parked: Vec<_> = (0..MAX_REFUSED_TOKEN_WAITERS)
            .map(|_| {
                let waiter = console.clone();
                tokio::spawn(async move { waiter.refreshed_for_refused_token().await })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            console.refresh.token_waiters.load(Ordering::SeqCst),
            MAX_REFUSED_TOKEN_WAITERS
        );
        assert_eq!(
            console.refresh.waiters.load(Ordering::SeqCst),
            0,
            "refused tokens never take a device certificate's slot"
        );
        let started = Instant::now();
        assert!(
            !console.refreshed_for_refused_token().await,
            "a refused token past the cap does not wait and is refused as usual"
        );
        assert!(started.elapsed() < Duration::from_millis(400));
        console.sync_finished();
        for waiter in parked {
            let refreshed = waiter
                .await
                .unwrap_or_else(|error| panic!("waiter: {error}"));
            assert!(
                refreshed,
                "the finished refresh releases every parked token"
            );
        }
        assert_eq!(console.refresh.token_waiters.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn without_a_trust_sync_a_refused_token_never_waits() {
        let console = ConsoleAnchor::new();
        console.publish(&anchor(Some("deployment")), &kids(&[]));
        let started = Instant::now();
        assert!(!console.refreshed_for_refused_token().await);
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_kid_already_in_the_anchor_is_not_announced() {
        let console = ConsoleAnchor::new();
        console.publish(
            &anchor(Some("deployment")),
            &kids(&["k1_AzliGSN_daZPEq63", "k1_other"]),
        );
        let snapshot = console.snapshot().unwrap_or_else(|| panic!("published"));
        assert_eq!(snapshot.announced.as_ref(), &kids(&["k1_other"]));
    }
}
