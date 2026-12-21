use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::ids::{TenantId, UserId};

#[derive(Debug, Clone, Copy, Serialize)]
pub enum AuditOutcome {
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "error")]
    Error,
    #[serde(rename = "policy_denied")]
    PolicyDenied,
    #[serde(rename = "quota_exceeded")]
    QuotaExceeded,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub user_id: UserId,
    pub request_id: uuid::Uuid,
    pub model_id: String,
    pub provider_id: String,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub outcome: AuditOutcome,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration_key_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wire_user_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub llm_tool_call_count: u32,
    pub attachment_count: u32,
    pub attachment_bytes: u64,
    pub record_metrics: bool,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionCryptoAction {
    Scan,
    Purge,
    ResealTitle,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCryptoAuditEvent {
    pub subject_user_id: UserId,
    pub actor_user_id: UserId,
    pub request_id: uuid::Uuid,
    pub action: SessionCryptoAction,
    pub initiated_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator_email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub sessions_scanned: u32,
    pub sessions_affected: u32,
    pub sessions_purged: u32,
    pub messages_unavailable: u32,
    pub folders_scanned: u32,
    pub folders_affected: u32,
    pub attachments_unavailable: u32,
    pub session_ids_sample: Vec<uuid::Uuid>,
    pub session_ids_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolApprovalAuditEvent {
    pub approval_id: uuid::Uuid,
    pub request_id: uuid::Uuid,
    pub action: &'static str,
    pub user_id: UserId,
    pub session_id: Option<uuid::Uuid>,
    pub tool_name: Option<String>,
    pub server_name: Option<String>,
    pub auth_method: &'static str,
    pub integration_key_id: Option<uuid::Uuid>,
    pub occurred_at: chrono::DateTime<chrono::Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refusal_class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocks: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_limit: Option<u32>,
}

pub const AUDIT_DROPPED_ACTION: &str = "gateway.audit.dropped";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditDroppedEntry {
    pub kind: String,
    pub reason: String,
    pub dropped: u64,
    pub first_dropped_at: DateTime<Utc>,
    pub last_dropped_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditDroppedEvent {
    pub request_id: uuid::Uuid,
    pub action: &'static str,
    pub dropped: u64,
    pub first_dropped_at: DateTime<Utc>,
    pub last_dropped_at: DateTime<Utc>,
    pub entries: Vec<AuditDroppedEntry>,
}

impl AuditDroppedEvent {
    #[must_use]
    pub fn summarise(request_id: uuid::Uuid, entries: Vec<AuditDroppedEntry>) -> Option<Self> {
        let first_dropped_at = entries.iter().map(|entry| entry.first_dropped_at).min()?;
        let last_dropped_at = entries.iter().map(|entry| entry.last_dropped_at).max()?;
        let dropped = entries
            .iter()
            .fold(0u64, |total, entry| total.saturating_add(entry.dropped));
        Some(Self {
            request_id,
            action: AUDIT_DROPPED_ACTION,
            dropped,
            first_dropped_at,
            last_dropped_at,
            entries,
        })
    }
}

pub const SESSION_RETENTION_PURGE_ACTION: &str = "gateway.session_retention.purge";
pub const SESSION_RETENTION_SYSTEM_INITIATOR: &str = "system";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRetentionUserCount {
    pub user_id: UserId,
    pub sessions_purged: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRetentionAuditEvent {
    pub request_id: uuid::Uuid,
    pub action: String,
    pub initiated_by: String,
    pub cutoff: DateTime<Utc>,
    pub retention_days: u32,
    pub sessions_purged: u64,
    pub users: Vec<SessionRetentionUserCount>,
    pub users_truncated: bool,
}

pub const SESSION_DELETE_ACTION: &str = "gateway.session.delete";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionDeleteScope {
    One,
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDeleteAuditEvent {
    pub request_id: uuid::Uuid,
    pub action: &'static str,
    pub user_id: UserId,
    pub sessions_deleted: u64,
    pub shared_copies_removed: u64,
    pub scope: SessionDeleteScope,
}

impl SessionDeleteAuditEvent {
    #[must_use]
    pub fn new(
        user_id: UserId,
        scope: SessionDeleteScope,
        sessions_deleted: u64,
        shared_copies_removed: u64,
    ) -> Self {
        Self {
            request_id: uuid::Uuid::now_v7(),
            action: SESSION_DELETE_ACTION,
            user_id,
            sessions_deleted,
            shared_copies_removed,
            scope,
        }
    }
}

pub const SESSION_DOWNLOAD_ACTION: &str = "gateway.session.download";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionDownloadAuditFormat {
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDownloadAuditEvent {
    pub request_id: uuid::Uuid,
    pub action: &'static str,
    pub user_id: UserId,
    pub session_id: uuid::Uuid,
    pub messages: u64,
    pub format: SessionDownloadAuditFormat,
}

impl SessionDownloadAuditEvent {
    #[must_use]
    pub fn new(user_id: UserId, session_id: uuid::Uuid, messages: u64) -> Self {
        Self {
            request_id: uuid::Uuid::now_v7(),
            action: SESSION_DOWNLOAD_ACTION,
            user_id,
            session_id,
            messages,
            format: SessionDownloadAuditFormat::Markdown,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UsageMeasurement {
    Reported,
    Estimated,
    #[default]
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageRecord {
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub model_id: String,
    pub provider_id: String,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub reasoning_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_write_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(rename = "clientId")]
    pub client_id: Option<String>,
    #[serde(rename = "clientType")]
    pub client_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_name: Option<String>,
    pub occurred_at: DateTime<Utc>,
    pub measurement_source: UsageMeasurement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reservation_id: Option<uuid::Uuid>,
    #[serde(skip)]
    pub idempotency_key: Option<String>,
}

impl UsageRecord {
    #[must_use]
    pub fn new_idempotency_key() -> Option<String> {
        Some(uuid::Uuid::now_v7().to_string())
    }

    #[must_use]
    pub fn with_idempotency_key(self) -> Self {
        match self.idempotency_key.as_deref().map(str::trim) {
            Some(existing) if !existing.is_empty() => self,
            _ => Self {
                idempotency_key: Self::new_idempotency_key(),
                ..self
            },
        }
    }

    #[must_use]
    pub fn idempotency_key(&self) -> Option<&str> {
        self.idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanaryTripRecord {
    pub surface: String,
    pub action: String,
    pub digests: Vec<String>,
    pub match_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration_key_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<uuid::Uuid>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DlpEventRecord {
    pub surface: String,
    pub category: String,
    pub action: String,
    pub match_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration_key_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub matched_kinds: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RequestLogRecord {
    pub request_id: uuid::Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
    pub provider: String,
    pub model: String,
    pub source_surface: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration_key_safe_ref: Option<uuid::Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requester_safe_ref: Option<uuid::Uuid>,
    pub outcome: String,
    pub error_class: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failover_used: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TraceSpanStatus {
    Ok,
    Error,
}

impl From<AuditOutcome> for TraceSpanStatus {
    fn from(outcome: AuditOutcome) -> Self {
        match outcome {
            AuditOutcome::Success => Self::Ok,
            AuditOutcome::Cancelled
            | AuditOutcome::Error
            | AuditOutcome::PolicyDenied
            | AuditOutcome::QuotaExceeded => Self::Error,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementSource {
    Reported,
    Estimated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSpanModelAttributes {
    pub model_id: String,
    pub provider_id: String,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub measurement_source: MeasurementSource,
    pub attachment_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSpanAttributes {
    pub request_id: uuid::Uuid,
    pub outcome: AuditOutcome,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub model: Option<TraceSpanModelAttributes>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSpanRecord {
    pub trace_id: String,
    pub span_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_span_id: Option<String>,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<uuid::Uuid>,
    pub started_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    pub status: TraceSpanStatus,
    pub attributes: TraceSpanAttributes,
}

#[derive(Debug, Clone, Serialize)]
pub struct TraceSpanBatch {
    pub spans: Vec<TraceSpanRecord>,
}
