use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use reqwest::StatusCode;
use serde::Serialize;
use tracing::warn;

use crate::admin::{UsageMeasurement, UsageRecord, UsageRecorded};

pub const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

pub const MAX_REJECTION_REASON_BYTES: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeliveryFailure {
    Rejected { status: u16, reason: String },
    Unavailable { retry_after: Option<Duration> },
}

pub const USAGE_RETRY_DELAYS: [Duration; 2] =
    [Duration::from_millis(250), Duration::from_millis(1000)];

const MAX_REJECTION_BODY_BYTES: usize = 4 * 1024;

#[must_use]
pub fn is_retryable_status(status: StatusCode) -> bool {
    status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS
}

#[must_use]
pub fn jittered(delay: Duration) -> Duration {
    delay.mul_f64(rand::random::<f64>().mul_add(0.4, 0.8))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecordBody<'a> {
    pub model_id: &'a str,
    pub provider_id: &'a str,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub reasoning_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_write_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    pub client_id: Option<&'a str>,
    pub client_type: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_source: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub persona_name: Option<&'a str>,
    pub occurred_at: DateTime<Utc>,
    pub measurement_source: UsageMeasurement,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reservation_id: Option<uuid::Uuid>,
}

impl<'a> From<&'a UsageRecord> for UsageRecordBody<'a> {
    fn from(record: &'a UsageRecord) -> Self {
        Self {
            model_id: &record.model_id,
            provider_id: &record.provider_id,
            input_tokens: record.input_tokens,
            output_tokens: record.output_tokens,
            reasoning_tokens: record.reasoning_tokens,
            cache_read_tokens: record.cache_read_tokens,
            cache_write_tokens: record.cache_write_tokens,
            agent_id: record.agent_id,
            session_id: record.session_id.as_deref(),
            request_id: record.request_id.as_deref(),
            duration_ms: record.duration_ms,
            client_id: record.client_id.as_deref(),
            client_type: record.client_type.as_deref(),
            usage_source: record.usage_source.as_deref(),
            persona_name: crate::usage_persona::reportable_persona_name(
                record.persona_name.as_deref(),
            ),
            occurred_at: record.occurred_at,
            measurement_source: record.measurement_source,
            reservation_id: record.reservation_id,
        }
    }
}

enum AttemptOutcome {
    Delivered,
    Retryable { retry_after: Option<Duration> },
    Rejected { status: u16, reason: String },
}

async fn bounded_text(mut response: reqwest::Response) -> String {
    let mut body = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        let room = MAX_REJECTION_BODY_BYTES.saturating_sub(body.len());
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if body.len() >= MAX_REJECTION_BODY_BYTES {
            break;
        }
    }
    String::from_utf8_lossy(&body).into_owned()
}

#[must_use]
pub fn rejection_reason(body: &str) -> String {
    let printable: String = body
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = printable.trim();
    let mut end = trimmed.len().min(MAX_REJECTION_REASON_BYTES);
    while !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].to_string()
}

async fn attempt(
    http: &reqwest::Client,
    url: &str,
    bearer: &str,
    record: &UsageRecord,
    idempotency_key: &str,
) -> AttemptOutcome {
    let request = crate::request_correlation::house(http.post(url))
        .header("authorization", bearer)
        .header(IDEMPOTENCY_KEY_HEADER, idempotency_key)
        .json(&UsageRecordBody::from(record));
    match request.send().await {
        Ok(response) if response.status().is_success() => {
            match response
                .json::<crate::admin::DataEnvelope<UsageRecorded>>()
                .await
            {
                Ok(_) => AttemptOutcome::Delivered,
                Err(error) => {
                    warn!(error = %error, "usage record reply does not match the internal contract; will retry");
                    AttemptOutcome::Retryable { retry_after: None }
                }
            }
        }
        Ok(response) if is_retryable_status(response.status()) => {
            warn!(status = %response.status(), "usage record attempt failed; will retry");
            let retry_after =
                crate::retry_after::from_headers(response.headers(), SystemTime::now());
            AttemptOutcome::Retryable { retry_after }
        }
        Ok(response) => {
            let status = response.status().as_u16();
            let reason = rejection_reason(&bounded_text(response).await);
            warn!(
                status,
                reason = %reason,
                "usage record rejected by admin-console"
            );
            AttemptOutcome::Rejected { status, reason }
        }
        Err(error) => {
            warn!(error = %error, "usage record post failed; will retry");
            AttemptOutcome::Retryable { retry_after: None }
        }
    }
}

pub async fn deliver_usage_record(
    http: &reqwest::Client,
    url: &str,
    bearer: &str,
    record: UsageRecord,
    retry_delays: &[Duration],
) -> std::result::Result<(), DeliveryFailure> {
    let keyed = record.with_idempotency_key();
    let Some(idempotency_key) = keyed.idempotency_key().map(str::to_string) else {
        return Err(DeliveryFailure::Rejected {
            status: 0,
            reason: String::from("the usage record has no idempotency key"),
        });
    };
    let mut retry_after = None;
    let schedule = std::iter::once(None).chain(retry_delays.iter().copied().map(Some));
    for delay in schedule {
        if let Some(delay) = delay {
            tokio::time::sleep(retry_after.unwrap_or_else(|| jittered(delay))).await;
        }
        match attempt(http, url, bearer, &keyed, &idempotency_key).await {
            AttemptOutcome::Delivered => return Ok(()),
            AttemptOutcome::Rejected { status, reason } => {
                return Err(DeliveryFailure::Rejected { status, reason });
            }
            AttemptOutcome::Retryable { retry_after: wait } => retry_after = wait,
        }
    }
    warn!(
        attempts = retry_delays.len() + 1,
        "usage record not delivered after bounded retries"
    );
    Err(DeliveryFailure::Unavailable { retry_after })
}

#[cfg(test)]
#[path = "usage_delivery_tests.rs"]
mod tests;
