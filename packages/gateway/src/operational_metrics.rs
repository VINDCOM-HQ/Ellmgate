use axum::{extract::Request, middleware::Next, response::Response};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

pub static OUTBOX_ENQUEUED: AtomicU64 = AtomicU64::new(0);
pub static OUTBOX_DELIVERED: AtomicU64 = AtomicU64::new(0);
pub static OUTBOX_ENQUEUE_FAILURES: AtomicU64 = AtomicU64::new(0);
pub static PROVISIONAL_DEAD_LETTERED: AtomicU64 = AtomicU64::new(0);
pub static OUTBOX_DELIVERY_FAILURES: AtomicU64 = AtomicU64::new(0);
pub static OUTBOX_PENDING: AtomicU64 = AtomicU64::new(0);
pub static OUTBOX_OLDEST_SECONDS: AtomicU64 = AtomicU64::new(0);
pub static ACCOUNTING_READY: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_ENQUEUED: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_DELIVERED: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_ENQUEUE_FAILURES: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_DELIVERY_FAILURES: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_PARKED: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_REFUSED_FULL: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_PENDING: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_OLDEST_SECONDS: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_PARKED_PENDING: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_DROPPED_UNDELIVERABLE: AtomicU64 = AtomicU64::new(0);
pub static AUDIT_DROP_SUMMARIES: AtomicU64 = AtomicU64::new(0);
pub static POLICY_BLOCK_COUNT_UNAVAILABLE: AtomicU64 = AtomicU64::new(0);
static HTTP_COMPLETED: [AtomicU64; 5] = [const { AtomicU64::new(0) }; 5];
static HTTP_MICROS: AtomicU64 = AtomicU64::new(0);
static HTTP_ACTIVE: AtomicU64 = AtomicU64::new(0);

struct ActiveRequest;
impl Drop for ActiveRequest {
    fn drop(&mut self) {
        HTTP_ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn observe(request: Request, next: Next) -> Response {
    HTTP_ACTIVE.fetch_add(1, Ordering::Relaxed);
    let _active = ActiveRequest;
    let started = Instant::now();
    let response = next.run(request).await;
    let class = (response.status().as_u16() / 100).clamp(1, 5) as usize - 1;
    HTTP_COMPLETED[class].fetch_add(1, Ordering::Relaxed);
    HTTP_MICROS.fetch_add(
        started.elapsed().as_micros().min(u64::MAX as u128) as u64,
        Ordering::Relaxed,
    );
    response
}

pub fn render() -> String {
    let mut text = String::new();
    for (name, kind, value) in [
        ("gateway_usage_enqueued_total", "counter", &OUTBOX_ENQUEUED),
        (
            "gateway_usage_delivered_total",
            "counter",
            &OUTBOX_DELIVERED,
        ),
        (
            "gateway_usage_enqueue_failures_total",
            "counter",
            &OUTBOX_ENQUEUE_FAILURES,
        ),
        (
            "gateway_usage_provisional_dead_lettered_total",
            "counter",
            &PROVISIONAL_DEAD_LETTERED,
        ),
        (
            "gateway_usage_delivery_failures_total",
            "counter",
            &OUTBOX_DELIVERY_FAILURES,
        ),
        ("gateway_usage_pending", "gauge", &OUTBOX_PENDING),
        (
            "gateway_usage_oldest_pending_seconds",
            "gauge",
            &OUTBOX_OLDEST_SECONDS,
        ),
        ("gateway_accounting_ready", "gauge", &ACCOUNTING_READY),
        ("gateway_audit_enqueued_total", "counter", &AUDIT_ENQUEUED),
        ("gateway_audit_delivered_total", "counter", &AUDIT_DELIVERED),
        (
            "gateway_audit_enqueue_failures_total",
            "counter",
            &AUDIT_ENQUEUE_FAILURES,
        ),
        (
            "gateway_audit_delivery_failures_total",
            "counter",
            &AUDIT_DELIVERY_FAILURES,
        ),
        ("gateway_audit_parked_total", "counter", &AUDIT_PARKED),
        (
            "gateway_audit_refused_full_total",
            "counter",
            &AUDIT_REFUSED_FULL,
        ),
        ("gateway_audit_pending", "gauge", &AUDIT_PENDING),
        (
            "gateway_audit_oldest_pending_seconds",
            "gauge",
            &AUDIT_OLDEST_SECONDS,
        ),
        (
            "gateway_audit_parked_pending",
            "gauge",
            &AUDIT_PARKED_PENDING,
        ),
        (
            "gateway_audit_dropped_undeliverable_total",
            "counter",
            &AUDIT_DROPPED_UNDELIVERABLE,
        ),
        (
            "gateway_audit_drop_summaries_total",
            "counter",
            &AUDIT_DROP_SUMMARIES,
        ),
        (
            "gateway_policy_block_count_unavailable_total",
            "counter",
            &POLICY_BLOCK_COUNT_UNAVAILABLE,
        ),
        ("gateway_http_active_requests", "gauge", &HTTP_ACTIVE),
    ] {
        text.push_str(&format!(
            "# TYPE {name} {kind}\n{name} {}\n",
            value.load(Ordering::Relaxed)
        ));
    }
    text.push_str("# TYPE gateway_http_responses_total counter\n");
    for (index, value) in HTTP_COMPLETED.iter().enumerate() {
        text.push_str(&format!(
            "gateway_http_responses_total{{status_class=\"{}xx\"}} {}\n",
            index + 1,
            value.load(Ordering::Relaxed)
        ));
    }
    text.push_str(&format!("# TYPE gateway_http_response_headers_seconds_total counter\ngateway_http_response_headers_seconds_total {}\n", HTTP_MICROS.load(Ordering::Relaxed) as f64 / 1_000_000.0));
    let now_seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    text.push_str(&crate::device_assertion::metrics::render(now_seconds));
    text.push_str(&crate::revocation_feed::credential_epochs::metrics::render());
    text
}

#[cfg(test)]
mod tests {
    #[test]
    fn metrics_are_nonempty_and_have_only_bounded_labels() {
        let output = super::render();
        assert!(output.contains("gateway_usage_pending"));
        assert!(output.contains("gateway_audit_pending"));
        assert!(output.contains("gateway_audit_refused_full_total"));
        assert!(output.contains("status_class=\"5xx\""));
        assert!(!output.contains("tenant_id"));
        assert!(!output.contains("user_id"));
        assert!(!output.contains("model_id"));
    }
}
