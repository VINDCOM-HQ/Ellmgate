use std::fmt::Write as _;
use std::sync::atomic::{AtomicU64, Ordering};

use gateway_core::device_refusal::DeviceRefusalReason;

use super::outcome::Outcome;
use crate::device_policy::PolicyMode;

const REQUIRED_REASONS: [DeviceRefusalReason; 3] = [
    DeviceRefusalReason::NoDevice,
    DeviceRefusalReason::Asserted,
    DeviceRefusalReason::AttestationStale,
];

const fn required_index(reason: DeviceRefusalReason) -> Option<usize> {
    match reason {
        DeviceRefusalReason::NoDevice => Some(0),
        DeviceRefusalReason::Asserted => Some(1),
        DeviceRefusalReason::AttestationStale => Some(2),
        _ => None,
    }
}

static OUTCOMES: [AtomicU64; Outcome::ALL.len()] =
    [const { AtomicU64::new(0) }; Outcome::ALL.len()];
static REQUIRED_REFUSALS: [[AtomicU64; REQUIRED_REASONS.len()]; PolicyMode::ALL.len()] =
    [const { [const { AtomicU64::new(0) }; REQUIRED_REASONS.len()] }; PolicyMode::ALL.len()];
static CERT_CACHE_HITS: AtomicU64 = AtomicU64::new(0);
static CERT_CACHE_MISSES: AtomicU64 = AtomicU64::new(0);
static AUDIT_DROPPED: AtomicU64 = AtomicU64::new(0);
static AUDIT_DROPPED_REQUESTS: AtomicU64 = AtomicU64::new(0);
static AUDIT_AGGREGATED: AtomicU64 = AtomicU64::new(0);
static FEED_FAILURES: AtomicU64 = AtomicU64::new(0);
static FEED_ENTRIES: AtomicU64 = AtomicU64::new(0);
static FEED_LAST_SUCCESS: AtomicU64 = AtomicU64::new(0);

pub fn outcome(outcome: Outcome) {
    OUTCOMES[outcome.index()].fetch_add(1, Ordering::Relaxed);
}

pub fn required_refusal(reason: DeviceRefusalReason, mode: PolicyMode) {
    if let Some(index) = required_index(reason) {
        REQUIRED_REFUSALS[mode.index()][index].fetch_add(1, Ordering::Relaxed);
    }
}

#[must_use]
pub fn required_count(reason: DeviceRefusalReason, mode: PolicyMode) -> u64 {
    required_index(reason).map_or(0, |index| {
        REQUIRED_REFUSALS[mode.index()][index].load(Ordering::Relaxed)
    })
}

pub fn cert_cache_hit() {
    CERT_CACHE_HITS.fetch_add(1, Ordering::Relaxed);
}

pub fn cert_cache_miss() {
    CERT_CACHE_MISSES.fetch_add(1, Ordering::Relaxed);
}

pub fn audit_dropped(records: u64, requests: u64) {
    AUDIT_DROPPED.fetch_add(records, Ordering::Relaxed);
    AUDIT_DROPPED_REQUESTS.fetch_add(requests, Ordering::Relaxed);
}

pub fn audit_aggregated() {
    AUDIT_AGGREGATED.fetch_add(1, Ordering::Relaxed);
}

pub fn feed_failure() {
    FEED_FAILURES.fetch_add(1, Ordering::Relaxed);
}

pub fn feed_synced(now_seconds: u64, entries: usize) {
    FEED_LAST_SUCCESS.store(now_seconds, Ordering::Relaxed);
    FEED_ENTRIES.store(
        u64::try_from(entries).unwrap_or(u64::MAX),
        Ordering::Relaxed,
    );
}

#[must_use]
pub fn outcome_count(outcome: Outcome) -> u64 {
    OUTCOMES[outcome.index()].load(Ordering::Relaxed)
}

#[must_use]
pub fn cert_cache_hit_count() -> u64 {
    CERT_CACHE_HITS.load(Ordering::Relaxed)
}

#[must_use]
pub fn audit_dropped_count() -> u64 {
    AUDIT_DROPPED.load(Ordering::Relaxed)
}

#[must_use]
pub fn audit_dropped_requests_count() -> u64 {
    AUDIT_DROPPED_REQUESTS.load(Ordering::Relaxed)
}

#[must_use]
pub fn audit_aggregated_count() -> u64 {
    AUDIT_AGGREGATED.load(Ordering::Relaxed)
}

fn counter(text: &mut String, name: &str, value: u64) {
    let _ = write!(text, "# TYPE {name} counter\n{name} {value}\n");
}

#[must_use]
pub fn render(now_seconds: u64) -> String {
    let mut text = String::from("# TYPE gateway_device_assertion_total counter\n");
    for outcome in Outcome::ALL {
        let _ = writeln!(
            text,
            "gateway_device_assertion_total{{outcome=\"{}\"}} {}",
            outcome.label(),
            outcome_count(outcome)
        );
    }
    text.push_str("# TYPE gateway_enrolled_device_refused_total counter\n");
    for mode in PolicyMode::ALL {
        for reason in REQUIRED_REASONS {
            let _ = writeln!(
                text,
                "gateway_enrolled_device_refused_total{{reason=\"{}\",mode=\"{}\"}} {}",
                reason.as_str(),
                mode.label(),
                required_count(reason, mode)
            );
        }
    }
    counter(
        &mut text,
        "gateway_device_cert_cache_hits_total",
        CERT_CACHE_HITS.load(Ordering::Relaxed),
    );
    counter(
        &mut text,
        "gateway_device_cert_cache_misses_total",
        CERT_CACHE_MISSES.load(Ordering::Relaxed),
    );
    counter(
        &mut text,
        "gateway_device_refusal_audit_dropped_total",
        audit_dropped_count(),
    );
    counter(
        &mut text,
        "gateway_device_refusal_audit_dropped_requests_total",
        audit_dropped_requests_count(),
    );
    counter(
        &mut text,
        "gateway_device_refusal_audit_aggregated_total",
        audit_aggregated_count(),
    );
    counter(
        &mut text,
        "gateway_revocation_feed_failures_total",
        FEED_FAILURES.load(Ordering::Relaxed),
    );
    let last = FEED_LAST_SUCCESS.load(Ordering::Relaxed);
    let lag = if last == 0 {
        -1
    } else {
        i64::try_from(now_seconds.saturating_sub(last)).unwrap_or(i64::MAX)
    };
    let _ = write!(
        text,
        "# TYPE gateway_revocation_feed_lag_seconds gauge\ngateway_revocation_feed_lag_seconds {lag}\n# TYPE gateway_revocation_feed_entries gauge\ngateway_revocation_feed_entries {}\n",
        FEED_ENTRIES.load(Ordering::Relaxed)
    );
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_outcome_has_a_bounded_label_and_no_identifiers_are_rendered() {
        outcome(Outcome::Verified);
        required_refusal(DeviceRefusalReason::Asserted, PolicyMode::Enforce);
        required_refusal(DeviceRefusalReason::NoDevice, PolicyMode::Report);
        required_refusal(DeviceRefusalReason::Malformed, PolicyMode::Enforce);
        let rendered = render(1_800_000_000);
        for outcome in Outcome::ALL {
            assert!(rendered.contains(&format!("outcome=\"{}\"", outcome.label())));
        }
        assert!(rendered.contains("outcome=\"would_refuse\""));
        for mode in ["enforce", "report"] {
            for reason in ["no_device", "asserted", "attestation_stale"] {
                assert!(rendered.contains(&format!(
                    "gateway_enrolled_device_refused_total{{reason=\"{reason}\",mode=\"{mode}\"}}"
                )));
            }
        }
        assert!(!rendered.contains("gateway_enrolled_device_refused_total{reason=\"asserted\"}"));
        assert!(!rendered.contains("reason=\"malformed\""));
        assert!(!rendered.contains("user_id"));
        assert!(!rendered.contains("tenant_id"));
        assert!(rendered.contains("gateway_revocation_feed_lag_seconds"));
        assert!(rendered.contains("gateway_device_refusal_audit_aggregated_total "));
        assert!(rendered.contains("gateway_device_refusal_audit_dropped_requests_total "));
    }

    #[test]
    fn a_dropped_record_counts_every_request_it_carried() {
        let records = audit_dropped_count();
        let requests = audit_dropped_requests_count();
        audit_dropped(2, 9);
        assert!(audit_dropped_count() >= records + 2);
        assert!(audit_dropped_requests_count() >= requests + 9);
    }

    #[test]
    fn report_and_enforce_refusals_count_separately() {
        let before_report =
            required_count(DeviceRefusalReason::AttestationStale, PolicyMode::Report);
        let before_enforce =
            required_count(DeviceRefusalReason::AttestationStale, PolicyMode::Enforce);
        required_refusal(DeviceRefusalReason::AttestationStale, PolicyMode::Report);
        assert_eq!(
            required_count(DeviceRefusalReason::AttestationStale, PolicyMode::Report),
            before_report + 1
        );
        assert_eq!(
            required_count(DeviceRefusalReason::AttestationStale, PolicyMode::Enforce),
            before_enforce
        );
    }

    #[test]
    fn every_required_reason_has_its_own_counter_slot() {
        for (index, reason) in REQUIRED_REASONS.iter().enumerate() {
            assert_eq!(required_index(*reason), Some(index));
        }
        assert_eq!(required_index(DeviceRefusalReason::Revoked), None);
    }

    #[test]
    fn outcome_indexes_follow_the_declaration_order() {
        for (index, outcome) in Outcome::ALL.iter().enumerate() {
            assert_eq!(outcome.index(), index);
        }
    }
}
