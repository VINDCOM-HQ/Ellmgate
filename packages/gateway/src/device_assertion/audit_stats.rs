use std::sync::atomic::{AtomicU64, Ordering};

use gateway_core::device_heartbeat::{
    DEVICE_AUDIT_REPORTING_VERSION, DeviceAuditHeartbeat, HeartbeatDropped, HeartbeatEvaluated,
    MAX_HEARTBEAT_COUNTER, MAX_HEARTBEAT_WINDOW_SECONDS,
};
use gateway_core::device_refusal::DeviceRefusalOutcome;

use super::audit_windows::format_instant;
use super::metrics;
use crate::device_policy::PolicyMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropCause {
    QueueFull,
    WindowCap,
    DeliveryFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HeartbeatCounts {
    pub evaluated_enforce: u64,
    pub evaluated_report: u64,
    pub refused: u64,
    pub would_refuse: u64,
    pub dropped_queue_full: u64,
    pub dropped_window_cap: u64,
    pub dropped_delivery_failed: u64,
    pub dropped_requests: u64,
}

impl HeartbeatCounts {
    #[must_use]
    pub const fn since(self, base: Self) -> Self {
        Self {
            evaluated_enforce: self
                .evaluated_enforce
                .saturating_sub(base.evaluated_enforce),
            evaluated_report: self.evaluated_report.saturating_sub(base.evaluated_report),
            refused: self.refused.saturating_sub(base.refused),
            would_refuse: self.would_refuse.saturating_sub(base.would_refuse),
            dropped_queue_full: self
                .dropped_queue_full
                .saturating_sub(base.dropped_queue_full),
            dropped_window_cap: self
                .dropped_window_cap
                .saturating_sub(base.dropped_window_cap),
            dropped_delivery_failed: self
                .dropped_delivery_failed
                .saturating_sub(base.dropped_delivery_failed),
            dropped_requests: self.dropped_requests.saturating_sub(base.dropped_requests),
        }
    }
}

#[derive(Debug, Default)]
pub struct AuditStats {
    evaluated_enforce: AtomicU64,
    evaluated_report: AtomicU64,
    refused: AtomicU64,
    would_refuse: AtomicU64,
    dropped_queue_full: AtomicU64,
    dropped_window_cap: AtomicU64,
    dropped_delivery_failed: AtomicU64,
    dropped_requests: AtomicU64,
}

fn bump(counter: &AtomicU64, by: u64) {
    counter.fetch_add(by, Ordering::Relaxed);
}

impl AuditStats {
    pub fn evaluated(&self, mode: PolicyMode) {
        match mode {
            PolicyMode::Enforce => bump(&self.evaluated_enforce, 1),
            PolicyMode::Report => bump(&self.evaluated_report, 1),
        }
    }

    pub fn audited(&self, outcome: DeviceRefusalOutcome) {
        match outcome {
            DeviceRefusalOutcome::Refused => bump(&self.refused, 1),
            DeviceRefusalOutcome::WouldRefuse => bump(&self.would_refuse, 1),
        }
    }

    pub fn dropped(&self, cause: DropCause, records: u64, requests: u64) {
        let counter = match cause {
            DropCause::QueueFull => &self.dropped_queue_full,
            DropCause::WindowCap => &self.dropped_window_cap,
            DropCause::DeliveryFailed => &self.dropped_delivery_failed,
        };
        bump(counter, records);
        bump(&self.dropped_requests, requests);
        metrics::audit_dropped(records, requests);
    }

    #[must_use]
    pub fn snapshot(&self) -> HeartbeatCounts {
        let read = |counter: &AtomicU64| counter.load(Ordering::Relaxed);
        HeartbeatCounts {
            evaluated_enforce: read(&self.evaluated_enforce),
            evaluated_report: read(&self.evaluated_report),
            refused: read(&self.refused),
            would_refuse: read(&self.would_refuse),
            dropped_queue_full: read(&self.dropped_queue_full),
            dropped_window_cap: read(&self.dropped_window_cap),
            dropped_delivery_failed: read(&self.dropped_delivery_failed),
            dropped_requests: read(&self.dropped_requests),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditIdentity {
    pub instance_id: String,
    pub gateway_version: String,
}

impl AuditIdentity {
    #[must_use]
    pub fn of_this_process() -> Self {
        Self {
            instance_id: crate::gateway_identity::replica_id().to_string(),
            gateway_version: ellmgate_product_version::current().to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HeartbeatLedger {
    confirmed: HeartbeatCounts,
    since: u64,
}

impl HeartbeatLedger {
    #[must_use]
    pub fn new(started_at: u64) -> Self {
        Self {
            confirmed: HeartbeatCounts::default(),
            since: started_at,
        }
    }

    #[must_use]
    pub const fn pending(&self, current: HeartbeatCounts) -> (HeartbeatCounts, u64) {
        (current.since(self.confirmed), self.since)
    }

    pub fn confirm(&mut self, delivered: HeartbeatCounts, at: u64) {
        self.confirmed = delivered;
        self.since = at.max(self.since.saturating_add(1));
    }
}

fn capped(value: u64) -> u64 {
    value.min(MAX_HEARTBEAT_COUNTER)
}

#[must_use]
pub fn build_heartbeat(
    identity: &AuditIdentity,
    counts: HeartbeatCounts,
    window_start: u64,
    window_end: u64,
) -> Option<DeviceAuditHeartbeat> {
    if !DeviceAuditHeartbeat::instance_id_reportable(&identity.instance_id) {
        return None;
    }
    let start = window_start
        .min(window_end)
        .max(window_end.saturating_sub(MAX_HEARTBEAT_WINDOW_SECONDS));
    Some(DeviceAuditHeartbeat {
        instance_id: identity.instance_id.clone(),
        gateway_version: identity.gateway_version.clone(),
        reporting_version: DEVICE_AUDIT_REPORTING_VERSION,
        window_start: format_instant(start)?,
        window_end: format_instant(window_end)?,
        evaluated: HeartbeatEvaluated {
            enforce: capped(counts.evaluated_enforce),
            report: capped(counts.evaluated_report),
        },
        refused: capped(counts.refused),
        would_refuse: capped(counts.would_refuse),
        dropped: HeartbeatDropped {
            queue_full: capped(counts.dropped_queue_full),
            window_cap: capped(counts.dropped_window_cap),
            delivery_failed: capped(counts.dropped_delivery_failed),
        },
        dropped_requests: capped(counts.dropped_requests),
    })
}
