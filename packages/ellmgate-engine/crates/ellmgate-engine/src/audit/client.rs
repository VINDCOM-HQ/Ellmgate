use axum::Extension;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::client_audit::{
    ClientAuditAccepted, ClientAuditCategory, ClientAuditEvent, ClientAuditEventBatch,
    ClientAuditKind,
};
use ellmgate_engine_config::ClientApp;

use super::{
    AuditIdentity, MachineInfo, NIL_TENANT_ID, client_identity, unattributed_actor,
    withheld_machine,
};
use crate::api_errors::ApiError;
use crate::api_v1::body::data_body;
use crate::api_v1::extract::V1Json;
use crate::device_api::audit_batch::{
    AuditAgentType, ClientAuditRecord, ClientRecordCategory, ClientRecordDetails, DeviceAuditEvent,
    SecurityActionTaken, SecurityMatchType, SecuritySeverity,
};
use crate::runtime_auth::{TrustedLocalTransport, local_session_refusal};

const MAX_EVENT_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
pub(crate) const CLIENT_AUDIT_BURST: u64 = 60;
pub(crate) const CLIENT_AUDIT_REFILL_MS: u64 = 1_000;
const MAX_CLOCK_SKEW_MS: u64 = 5 * 60 * 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    Batch,
    Client,
    OccurredAt,
}

pub(crate) fn audit_agent_type(client: Option<ClientApp>) -> Option<AuditAgentType> {
    match client? {
        ClientApp::Tui => Some(AuditAgentType::Tui),
        ClientApp::Desktop => Some(AuditAgentType::Desktop),
        ClientApp::Vscode => Some(AuditAgentType::Vscode),
        _ => None,
    }
}

fn category(kind: ClientAuditKind) -> ClientRecordCategory {
    match kind.category() {
        ClientAuditCategory::Auth => ClientRecordCategory::Auth,
        ClientAuditCategory::Config => ClientRecordCategory::Config,
        ClientAuditCategory::Security => ClientRecordCategory::Security,
    }
}

fn details(event: &ClientAuditEvent) -> ClientRecordDetails {
    let reason = event.reason.clone();
    match event.kind.category() {
        ClientAuditCategory::Security => ClientRecordDetails {
            reason,
            match_type: Some(SecurityMatchType::ClientCheck),
            severity: Some(SecuritySeverity::High),
            action_taken: Some(SecurityActionTaken::Block),
            ..ClientRecordDetails::default()
        },
        ClientAuditCategory::Auth | ClientAuditCategory::Config => ClientRecordDetails {
            reason,
            ..ClientRecordDetails::default()
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TokenBucket {
    tokens: u64,
    updated_ms: u64,
}

impl TokenBucket {
    pub(crate) fn full(now_ms: u64) -> Self {
        Self {
            tokens: CLIENT_AUDIT_BURST,
            updated_ms: now_ms,
        }
    }

    pub(crate) fn take(&mut self, count: u64, now_ms: u64) -> Result<(), u64> {
        let earned = now_ms.saturating_sub(self.updated_ms) / CLIENT_AUDIT_REFILL_MS;
        if earned > 0 {
            self.tokens = self.tokens.saturating_add(earned).min(CLIENT_AUDIT_BURST);
            self.updated_ms = self
                .updated_ms
                .saturating_add(earned.saturating_mul(CLIENT_AUDIT_REFILL_MS));
        }
        if self.tokens >= CLIENT_AUDIT_BURST {
            self.updated_ms = now_ms;
        }
        if count <= self.tokens {
            self.tokens -= count;
            return Ok(());
        }
        let missing = count.saturating_sub(self.tokens);
        let wait_ms = missing
            .saturating_mul(CLIENT_AUDIT_REFILL_MS)
            .saturating_sub(now_ms.saturating_sub(self.updated_ms));
        Err(wait_ms.div_ceil(1_000).max(1))
    }
}

fn buckets() -> &'static std::sync::Mutex<std::collections::HashMap<&'static str, TokenBucket>> {
    static BUCKETS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<&'static str, TokenBucket>>,
    > = std::sync::OnceLock::new();
    BUCKETS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn admit(agent_type: AuditAgentType, count: usize, now_ms: u64) -> Result<(), u64> {
    let count = u64::try_from(count).unwrap_or(u64::MAX);
    let mut buckets = buckets()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    buckets
        .entry(agent_type.as_str())
        .or_insert_with(|| TokenBucket::full(now_ms))
        .take(count, now_ms)
}

pub(crate) fn occurred_in_window(occurred_ms: u64, now_ms: u64) -> bool {
    occurred_ms <= now_ms.saturating_add(MAX_CLOCK_SKEW_MS)
        && now_ms.saturating_sub(occurred_ms) <= MAX_EVENT_AGE_MS
}

pub(crate) fn to_record(
    event: &ClientAuditEvent,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
    now_ms: u64,
) -> ClientAuditRecord {
    let occurred_ms = event.occurred_at.as_millis().min(now_ms);
    ClientAuditRecord {
        event_id: u64::from(event.kind.event_id()),
        timestamp: crate::clock::iso8601_millis(occurred_ms),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: category(event.kind),
        action: event.kind,
        details: details(event),
    }
}

pub(crate) fn accept(
    batch: &ClientAuditEventBatch,
    client: Option<ClientApp>,
    machine: &MachineInfo,
    now_ms: u64,
) -> Result<Vec<(AuditAgentType, DeviceAuditEvent)>, Refusal> {
    if !batch.within_limits() {
        return Err(Refusal::Batch);
    }
    let agent_type = audit_agent_type(client).ok_or(Refusal::Client)?;
    if !batch
        .events
        .iter()
        .all(|event| occurred_in_window(event.occurred_at.as_millis(), now_ms))
    {
        return Err(Refusal::OccurredAt);
    }
    Ok(batch
        .events
        .iter()
        .map(|event| {
            (
                agent_type,
                DeviceAuditEvent::Client(to_record(event, machine, agent_type, now_ms)),
            )
        })
        .collect())
}

fn refusal_response(refusal: Refusal) -> Response {
    let (path, message) = match refusal {
        Refusal::Batch => ("events", "Send between 1 and 20 audit events"),
        Refusal::Client => (
            "x-ellmgate-client",
            "Only the TUI, Desktop and VS Code clients record audit events",
        ),
        Refusal::OccurredAt => (
            "events",
            "An audit event must have happened within the last 7 days",
        ),
    };
    ApiError::invalid_request(path, message).into_response()
}

pub(crate) async fn record_audit_events(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
    V1Json(batch): V1Json<ClientAuditEventBatch>,
) -> Response {
    if let Some(refused) = local_session_refusal(transport) {
        return refused;
    }
    let machine = MachineInfo::resolve();
    let client = crate::agent_controls::client_from_headers(&headers);
    let accepted = match accept(&batch, client, &machine, crate::clock::now_ms()) {
        Ok(accepted) => accepted,
        Err(refusal) => return refusal_response(refusal),
    };
    if let Some((agent_type, _)) = accepted.first()
        && let Err(retry_after) = admit(*agent_type, accepted.len(), crate::clock::now_ms())
    {
        tracing::warn!(
            client = agent_type.as_str(),
            retry_after,
            "a client sent audit events faster than the engine accepts them"
        );
        return ApiError::new(crate::api_errors::ErrorCode::RateLimited)
            .with_retry_after(retry_after)
            .into_response();
    }
    let count = u32::try_from(accepted.len()).unwrap_or(u32::MAX);
    for (agent_type, event) in accepted {
        let identity: AuditIdentity = client_identity(agent_type);
        super::submit(identity, event);
    }
    (
        StatusCode::ACCEPTED,
        data_body(ClientAuditAccepted { accepted: count }),
    )
        .into_response()
}

pub(crate) fn engine_policy_violation(
    reason: &str,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
    now_ms: u64,
) -> DeviceAuditEvent {
    let event = ClientAuditEvent {
        kind: ClientAuditKind::PolicyViolation,
        occurred_at: ellmgate_engine_api::Timestamp::from_millis(now_ms),
        reason: ellmgate_engine_api::client_audit::ClientAuditReason::parse(reason).ok(),
    };
    DeviceAuditEvent::Client(to_record(&event, machine, agent_type, now_ms))
}

pub(crate) fn record_engine_policy_violation(reason: &str) {
    let identity = super::host_identity();
    let agent_type = AuditAgentType::from_name(&identity.agent_type).unwrap_or(AuditAgentType::Tui);
    let event = engine_policy_violation(
        reason,
        &MachineInfo::resolve(),
        agent_type,
        crate::clock::now_ms(),
    );
    super::submit(identity, event);
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
