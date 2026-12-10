use std::time::Duration;

use ellmgate_engine_api::client_audit::ClientAuditEventBatch;

use super::Client;
use super::call::refusal_of;

const AUDIT_EVENTS_PATH: &str = "/audit-events";
const RETRY_AFTER_HEADER: &str = "retry-after";
const AUDIT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditDelivery {
    Delivered,
    Retry(Option<Duration>),
    Refused,
}

pub(crate) fn delivery_of(status: u16, retry_after_seconds: Option<u64>) -> AuditDelivery {
    let retry_after = retry_after_seconds.map(Duration::from_secs);
    match status {
        200..=299 => AuditDelivery::Delivered,
        408 | 429 => AuditDelivery::Retry(retry_after),
        400..=499 => AuditDelivery::Refused,
        _ => AuditDelivery::Retry(retry_after),
    }
}

fn header_seconds(value: Option<String>) -> Option<u64> {
    value.and_then(|value| value.trim().parse::<u64>().ok())
}

impl Client {
    pub async fn record_audit_events(&self, batch: &ClientAuditEventBatch) -> AuditDelivery {
        let sent = self
            .request(reqwest::Method::POST, AUDIT_EVENTS_PATH)
            .with_timeout(AUDIT_TIMEOUT)
            .json(batch)
            .send()
            .await;
        let Ok(response) = sent else {
            return AuditDelivery::Retry(None);
        };
        let status = response.status().as_u16();
        if response.status().is_success() {
            return AuditDelivery::Delivered;
        }
        let header = header_seconds(response.header(RETRY_AFTER_HEADER));
        let refusal = refusal_of(response).await;
        delivery_of(status, refusal.retry_after_seconds.or(header))
    }
}

#[cfg(test)]
#[path = "audit_events_tests.rs"]
mod tests;
