use std::time::Duration;

use rand::Rng;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::client::{FeedClient, FeedRequest, FeedResponse, PAGE_LIMIT};
use super::credential_epochs;
use super::store::RevocationStore;
use crate::device_assertion::metrics;

const MAX_PAGES_PER_CYCLE: usize = 50;
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(15);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(120);
const CATCH_UP_DELAY: Duration = Duration::from_secs(1);
const ANCHOR_PENDING_DELAY: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cycle {
    Synced { poll_interval_seconds: u64 },
    Behind,
    AnchorPending,
    Overflowed,
    Deferred(Duration),
    Failed,
}

pub struct FeedConsumer {
    client: FeedClient,
    store: RevocationStore,
    cursor: Option<String>,
    resync_clean: bool,
    failures: u32,
}

#[must_use]
pub fn retry_delay(failures: u32) -> Duration {
    let doublings = failures.saturating_sub(1).min(8);
    RETRY_AFTER_FAILURE
        .saturating_mul(1u32 << doublings)
        .min(MAX_RETRY_DELAY)
}

fn jittered(base: Duration) -> Duration {
    base.mul_f64(rand::thread_rng().gen_range(0.8..1.2))
}

impl FeedConsumer {
    #[must_use]
    pub fn new(client: FeedClient, store: RevocationStore) -> Self {
        Self {
            client,
            store,
            cursor: None,
            resync_clean: true,
            failures: 0,
        }
    }

    fn next_request(&self) -> FeedRequest {
        self.cursor.as_ref().map_or(FeedRequest::Since, |cursor| {
            FeedRequest::Cursor(cursor.clone())
        })
    }

    pub async fn cycle(&mut self, now_seconds: u64) -> Cycle {
        let cycle = self.pages(now_seconds).await;
        match cycle {
            Cycle::Synced { .. } => self.failures = 0,
            Cycle::Failed | Cycle::Overflowed | Cycle::Deferred(_) => {
                self.failures = self.failures.saturating_add(1);
            }
            Cycle::Behind | Cycle::AnchorPending => {}
        }
        cycle
    }

    async fn pages(&mut self, now_seconds: u64) -> Cycle {
        for _ in 0..MAX_PAGES_PER_CYCLE {
            let request = self.next_request();
            if self.cursor.is_none() {
                self.resync_clean = true;
            }
            match self.client.fetch(&request, now_seconds).await {
                FeedResponse::Page(page) => {
                    if self.store.apply(&page.entries, now_seconds).overflowed {
                        self.cursor = None;
                        self.resync_clean = false;
                        return Cycle::Overflowed;
                    }
                    let advanced = page.next_cursor.is_some() && page.next_cursor != self.cursor;
                    if page.next_cursor.is_some() {
                        self.cursor = page.next_cursor;
                    }
                    if !(advanced && page.entries.len() >= PAGE_LIMIT) {
                        if self.resync_clean {
                            self.store.clear_overflow();
                        }
                        self.store.mark_synced(now_seconds);
                        metrics::feed_synced(now_seconds, self.store.entry_count());
                        credential_epochs::metrics::observe(&self.store, now_seconds);
                        return Cycle::Synced {
                            poll_interval_seconds: page.poll_interval_seconds,
                        };
                    }
                }
                FeedResponse::AnchorPending => return Cycle::AnchorPending,
                FeedResponse::CursorRejected => self.cursor = None,
                FeedResponse::Deferred(wait) => {
                    metrics::feed_failure();
                    return Cycle::Deferred(wait);
                }
                FeedResponse::Failed => {
                    metrics::feed_failure();
                    return Cycle::Failed;
                }
            }
        }
        Cycle::Behind
    }

    fn delay_after(&self, cycle: Cycle, now_seconds: u64) -> Duration {
        match cycle {
            Cycle::Synced {
                poll_interval_seconds,
            } => jittered(Duration::from_secs(poll_interval_seconds)),
            Cycle::Behind => CATCH_UP_DELAY,
            Cycle::AnchorPending => ANCHOR_PENDING_DELAY,
            Cycle::Overflowed => jittered(retry_delay(self.failures)),
            Cycle::Deferred(wait) => wait.min(crate::retry_after::MAX_RETRY_AFTER),
            Cycle::Failed => {
                if self.store.health(now_seconds).is_stale() {
                    tracing::warn!(
                        event = "revocation_feed",
                        outcome = "stale",
                        "the revocation feed has not synced for over two minutes; the last known revocations stay in force"
                    );
                }
                jittered(retry_delay(self.failures))
            }
        }
    }

    pub async fn run(mut self, cancel: CancellationToken) {
        loop {
            let now_seconds = crate::clock::unix_now();
            let cycle = tokio::select! {
                () = cancel.cancelled() => break,
                cycle = self.cycle(now_seconds) => cycle,
            };
            let delay = self.delay_after(cycle, now_seconds);
            tokio::select! {
                () = cancel.cancelled() => break,
                () = tokio::time::sleep(delay) => {}
            }
        }
        tracing::info!(
            event = "revocation_feed",
            "revocation feed consumer stopped"
        );
    }

    #[must_use]
    pub fn spawn(self, cancel: CancellationToken) -> JoinHandle<()> {
        tokio::spawn(self.run(cancel))
    }
}

#[cfg(test)]
impl FeedConsumer {
    pub(crate) fn failures(&self) -> u32 {
        self.failures
    }

    pub(crate) fn cursor(&self) -> Option<&str> {
        self.cursor.as_deref()
    }

    pub(crate) fn delay_for(&self, cycle: Cycle, now_seconds: u64) -> Duration {
        self.delay_after(cycle, now_seconds)
    }
}
