use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use tracing::{info, warn};

use crate::admin::{AdminClient, LicenseStatus, LicenseTier, RequestLogRecord};
use crate::console_refusal::RefusalBackoff;
use crate::error::{ForbiddenReason, GatewayError};

use super::request_log::REQUEST_LOG_ADMIN_TIMEOUT;

pub(crate) const MAX_HELD_REQUEST_LOGS: usize = 1_000;

const REQUEST_LOG_FEATURE: &str = "gatewayRequestLog";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Delivered {
    Accepted,
    LicenceRefused,
    Failed,
}

struct HeldRecord {
    record: RequestLogRecord,
    enterprise_period: u64,
}

pub(crate) struct RequestLogDelivery {
    refusal: RefusalBackoff,
    held: Mutex<VecDeque<HeldRecord>>,
    overflowed: AtomicU64,
    discarded: AtomicU64,
    enterprise_active: AtomicBool,
    enterprise_period: AtomicU64,
    licence: Mutex<Option<String>>,
    flusher: Mutex<Option<Arc<dyn AdminClient>>>,
}

fn records_allowed(status: &LicenseStatus) -> bool {
    status.is_usable()
        && status.tier == LicenseTier::Enterprise
        && status.entitlement_token.as_ref().is_none_or(|token| {
            crate::entitlement::token_grants_feature(Some(token), REQUEST_LOG_FEATURE)
        })
}

fn licence_fingerprint(status: &LicenseStatus) -> String {
    let grants = crate::entitlement::token_grants_feature(
        status.entitlement_token.as_ref(),
        REQUEST_LOG_FEATURE,
    );
    format!(
        "{:?}:{}:{:?}:{grants}",
        status.status, status.licensed, status.tier
    )
}

impl RequestLogDelivery {
    #[must_use]
    pub(crate) const fn new(refusal: RefusalBackoff) -> Self {
        Self {
            refusal,
            held: Mutex::new(VecDeque::new()),
            overflowed: AtomicU64::new(0),
            discarded: AtomicU64::new(0),
            enterprise_active: AtomicBool::new(false),
            enterprise_period: AtomicU64::new(0),
            licence: Mutex::new(None),
            flusher: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(crate) fn refusal(&self) -> &RefusalBackoff {
        &self.refusal
    }

    pub(crate) fn held(&self) -> usize {
        self.held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    pub(crate) fn overflowed(&self) -> u64 {
        self.overflowed.load(Ordering::Relaxed)
    }

    pub(crate) fn discarded(&self) -> u64 {
        self.discarded.load(Ordering::Relaxed)
    }

    fn hold(&self, record: RequestLogRecord) {
        let enterprise_period = self.enterprise_period.load(Ordering::SeqCst);
        if !self.enterprise_active.load(Ordering::SeqCst) {
            self.discarded.fetch_add(1, Ordering::Relaxed);
            return;
        }
        self.hold_stamped(record, enterprise_period);
    }

    fn hold_stamped(&self, record: RequestLogRecord, enterprise_period: u64) {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        held.push_back(HeldRecord {
            record,
            enterprise_period,
        });
        while held.len() > MAX_HELD_REQUEST_LOGS {
            held.pop_front();
            self.overflowed.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[cfg(test)]
    pub(crate) fn hold_in_period(&self, record: RequestLogRecord, enterprise_period: u64) {
        self.hold_stamped(record, enterprise_period);
    }

    #[cfg(test)]
    pub(crate) fn enterprise_period(&self) -> u64 {
        self.enterprise_period.load(Ordering::SeqCst)
    }

    fn take_held(&self) -> Vec<RequestLogRecord> {
        let drained: Vec<HeldRecord> = self
            .held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain(..)
            .collect();
        let current = self.enterprise_period.load(Ordering::SeqCst);
        let recordable = self.enterprise_active.load(Ordering::SeqCst);
        let (kept, stale): (Vec<HeldRecord>, Vec<HeldRecord>) = drained
            .into_iter()
            .partition(|held| recordable && held.enterprise_period == current);
        self.discard(stale.len());
        kept.into_iter().map(|held| held.record).collect()
    }

    fn discard(&self, count: usize) {
        if count > 0 {
            self.discarded
                .fetch_add(u64::try_from(count).unwrap_or(u64::MAX), Ordering::Relaxed);
        }
    }

    fn end_enterprise_period(&self) {
        self.enterprise_period.fetch_add(1, Ordering::SeqCst);
        let cleared = {
            let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
            let count = held.len();
            held.clear();
            count
        };
        self.discard(cleared);
        if cleared > 0 {
            info!(
                cleared,
                "the licence no longer allows request logs; the held request logs are discarded"
            );
        }
    }

    pub(crate) fn remember_flusher(&self, admin: &Arc<dyn AdminClient>) {
        let mut flusher = self.flusher.lock().unwrap_or_else(PoisonError::into_inner);
        if flusher.is_none() {
            *flusher = Some(Arc::clone(admin));
        }
    }

    fn known_flusher(&self) -> Option<Arc<dyn AdminClient>> {
        self.flusher
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn licence_changed(&self, status: &LicenseStatus) -> bool {
        let fingerprint = licence_fingerprint(status);
        let allowed = records_allowed(status);
        let was_allowed = self.enterprise_active.swap(allowed, Ordering::SeqCst);
        if was_allowed && !allowed {
            self.end_enterprise_period();
        }
        let mut seen = self.licence.lock().unwrap_or_else(PoisonError::into_inner);
        let changed = seen
            .as_ref()
            .is_some_and(|previous| *previous != fingerprint);
        *seen = Some(fingerprint);
        drop(seen);
        if changed {
            self.refusal.reset();
            info!(
                held = self.held(),
                overflowed = self.overflowed(),
                discarded = self.discarded(),
                "the licence changed; request log delivery resumes"
            );
        }
        changed
    }

    async fn deliver(&self, admin: &dyn AdminClient, record: RequestLogRecord) -> Delivered {
        match tokio::time::timeout(REQUEST_LOG_ADMIN_TIMEOUT, admin.record_request_log(record))
            .await
        {
            Ok(Ok(())) => {
                if let Some(recovery) = self.refusal.recovered() {
                    info!(
                        held_while_paused = recovery.dropped_while_paused,
                        "the admin console accepts request logs again"
                    );
                }
                Delivered::Accepted
            }
            Ok(Err(GatewayError::Forbidden(ForbiddenReason::License))) => {
                let refused = self.refusal.refused(Instant::now());
                if refused.first {
                    warn!(
                        retry_after_secs = refused.retry_after.as_secs(),
                        "the admin console licence refuses request logs; holding request logs until it accepts them"
                    );
                } else {
                    warn!(
                        retry_after_secs = refused.retry_after.as_secs(),
                        held_while_paused = refused.dropped_while_paused,
                        "the admin console licence still refuses request logs; extending the pause"
                    );
                }
                self.schedule_flush(refused.retry_after);
                Delivered::LicenceRefused
            }
            Ok(Err(error)) => {
                warn!(error = %error, "request log write failed (fail-soft)");
                Delivered::Failed
            }
            Err(_) => {
                warn!("request log write timed out (fail-soft)");
                Delivered::Failed
            }
        }
    }

    pub(crate) async fn send(&self, admin: &dyn AdminClient, record: RequestLogRecord) -> bool {
        if !self.refusal.admit(Instant::now()) {
            self.hold(record);
            return false;
        }
        if self.deliver(admin, record).await == Delivered::Accepted {
            self.flush_with(admin).await;
        }
        true
    }

    pub(crate) async fn flush_with(&self, admin: &dyn AdminClient) {
        for record in self.take_held() {
            if !self.refusal.admit(Instant::now()) {
                self.hold(record);
                continue;
            }
            self.deliver(admin, record).await;
        }
    }

    fn schedule_flush(&self, after: Duration) {
        let Some(admin) = self.known_flusher() else {
            return;
        };
        let Some(delivery) = self.as_static() else {
            return;
        };
        crate::lifecycle::spawn_tracked(async move {
            tokio::time::sleep(after).await;
            delivery.flush_with(admin.as_ref()).await;
        });
    }

    fn as_static(&self) -> Option<&'static Self> {
        std::ptr::eq(self, &super::request_log::REQUEST_LOG_DELIVERY)
            .then_some(&super::request_log::REQUEST_LOG_DELIVERY)
    }

    pub(crate) fn observe_licence(&self, status: &LicenseStatus) {
        if self.licence_changed(status) {
            self.schedule_flush(Duration::ZERO);
        }
    }
}
