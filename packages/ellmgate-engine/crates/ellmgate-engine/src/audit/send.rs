use std::time::Duration;

use futures_util::future::BoxFuture;

use super::{BatchSender, Reply, SendOutcome};
use crate::AppState;
use crate::device_api::DataBody;
use crate::device_api::audit_batch::{AUDIT_PATH, AuditBatchAccepted, REPORT_PATH};
use crate::enrollment::console::{ConsoleConsumer, resolve_admin_console_for};
use crate::enrollment::protocol::ProofPurpose;
use crate::enrollment::proved::{ProvedReply, send_proved};

const REQUEST_TIMEOUT_SECS: u64 = 10;
const IN_PROGRESS_CODE: &str = "idempotency_key_in_progress";

pub(super) fn random_u64() -> Option<u64> {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(u64::from_le_bytes(bytes))
}

const JITTER_FLOOR_PERMILLE: u64 = 800;
const JITTER_SPAN_PERMILLE: u64 = 400;

pub(super) fn jittered(nominal: Duration, cap: Duration, random: u64) -> Duration {
    let factor = JITTER_FLOOR_PERMILLE + random % (JITTER_SPAN_PERMILLE + 1);
    let millis = u64::try_from(nominal.as_millis()).unwrap_or(u64::MAX);
    Duration::from_millis(millis.saturating_mul(factor) / 1_000).min(cap)
}

pub(super) fn retry_after_of(headers: &reqwest::header::HeaderMap) -> Option<Duration> {
    let now = crate::clock::now_ms() / 1_000;
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| crate::enrollment::client::parse_retry_after(value, now))
        .map(Duration::from_secs)
}

pub(super) struct HttpSender {
    pub(super) state: AppState,
}

impl HttpSender {
    async fn post(&self, path: &str, key: Option<String>, body: String) -> Option<Reply> {
        let console = resolve_admin_console_for(ConsoleConsumer::Audit)
            .ok()
            .flatten()?;
        let bearer = crate::provision::read_bearer()?;
        let request =
            crate::house_headers::house(self.state.client.post(format!("{}{path}", console.url())))
                .header("Authorization", format!("Bearer {bearer}"))
                .header("Accept", "application/json")
                .header("Content-Type", "application/json");
        let request = match key {
            Some(key) => request.header("Idempotency-Key", key),
            None => request,
        }
        .body(body)
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS));
        match send_proved(&console, ProofPurpose::Audit, &bearer, request).await? {
            ProvedReply::Answered(response) => {
                let status = response.status().as_u16();
                let retry_after = retry_after_of(response.headers());
                let body = crate::enrollment::client::bounded_text(response)
                    .await
                    .unwrap_or_default();
                Some(Reply {
                    status,
                    body,
                    retry_after,
                })
            }
            ProvedReply::Refused(status) => Some(Reply {
                status,
                body: String::new(),
                retry_after: None,
            }),
        }
    }
}

impl BatchSender for HttpSender {
    fn send(&self, key: String, body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(self.post(AUDIT_PATH, Some(key), body))
    }

    fn send_report(&self, body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(self.post(REPORT_PATH, None, body))
    }
}

fn confirmed_count(body: &str) -> Option<u64> {
    let confirmed = DataBody::<AuditBatchAccepted>::decode(body)?;
    confirmed.accepted.checked_add(confirmed.duplicate)
}

pub(super) fn error_code(body: &str) -> Option<String> {
    ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())
        .map(|refusal| refusal.error.code)
}

pub(crate) fn classify_reply(reply: Option<&Reply>, sent: usize) -> SendOutcome {
    let Some(reply) = reply else {
        return SendOutcome::Retry(None);
    };
    match reply.status {
        200..=299 => {
            if confirmed_count(&reply.body) == Some(sent as u64) {
                SendOutcome::Delivered
            } else {
                tracing::warn!(
                    sent,
                    "audit console did not confirm every event in the batch; it stays queued for retry"
                );
                SendOutcome::Retry(None)
            }
        }
        400 | 413 => SendOutcome::Split,
        401 => SendOutcome::TokenExpired,
        403 => SendOutcome::Refused,
        409 if error_code(&reply.body).as_deref() == Some(IN_PROGRESS_CODE) => {
            SendOutcome::Retry(reply.retry_after)
        }
        429 | 500..=599 => SendOutcome::Retry(reply.retry_after),
        400..=499 => SendOutcome::Rejected,
        _ => SendOutcome::Retry(None),
    }
}
