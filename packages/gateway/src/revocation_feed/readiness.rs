use super::store::RevocationStore;

pub const FIRST_SYNC_GRACE_SECONDS: u64 = 180;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedReadiness {
    NotConsumed,
    Synced,
    AwaitingFirstSync,
    GraceElapsed,
}

impl FeedReadiness {
    #[must_use]
    pub fn is_ready(self) -> bool {
        self != Self::AwaitingFirstSync
    }

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::NotConsumed => "not_consumed",
            Self::Synced => "synced",
            Self::AwaitingFirstSync => "awaiting_first_sync",
            Self::GraceElapsed => "grace_elapsed",
        }
    }
}

#[derive(Clone, Debug)]
struct AwaitedFeed {
    store: RevocationStore,
    started_at_seconds: u64,
}

#[derive(Clone, Debug, Default)]
pub struct FeedReadinessGate {
    awaited: Option<AwaitedFeed>,
}

impl FeedReadinessGate {
    #[must_use]
    pub fn not_consumed() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn awaiting_first_sync(store: RevocationStore, started_at_seconds: u64) -> Self {
        Self {
            awaited: Some(AwaitedFeed {
                store,
                started_at_seconds,
            }),
        }
    }

    #[must_use]
    pub fn readiness(&self, now_seconds: u64) -> FeedReadiness {
        let Some(awaited) = &self.awaited else {
            return FeedReadiness::NotConsumed;
        };
        if awaited.store.has_synced() {
            return FeedReadiness::Synced;
        }
        if now_seconds.saturating_sub(awaited.started_at_seconds) >= FIRST_SYNC_GRACE_SECONDS {
            return FeedReadiness::GraceElapsed;
        }
        FeedReadiness::AwaitingFirstSync
    }
}

#[cfg(test)]
#[path = "readiness_tests.rs"]
mod tests;
