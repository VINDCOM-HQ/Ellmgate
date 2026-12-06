use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::timestamp::Timestamp;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportSurface {
    Tui,
    Desktop,
    Vscode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportPurpose {
    Colleague,
    Support,
    Archive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportAccess {
    View,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOutputMode {
    Truncated,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExportPreviewRequest {
    pub surface: ExportSurface,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportStats {
    pub messages: u64,
    pub parts: u64,
    pub tool_calls: u64,
    pub diffs: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportRedaction {
    pub scanner: String,
    pub version: String,
    pub counts: BTreeMap<String, u64>,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportPreview {
    pub preview_id: String,
    pub expires_at: Timestamp,
    pub title: String,
    pub bytes: u64,
    pub stats: SessionExportStats,
    pub redaction: SessionExportRedaction,
    pub includes_reasoning: bool,
    pub tool_output: ToolOutputMode,
    pub truncated_tool_outputs: u64,
    pub omitted_attachments: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DepartmentAudience {
    pub id: String,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExportAudience {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub users: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roles: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub departments: Option<Vec<DepartmentAudience>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<ExportAccess>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateSessionExportRequest {
    pub preview_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<ExportPurpose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_days: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<SessionExportAudience>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportReceipt {
    pub id: String,
    pub expires_at: String,
    pub content_sha256: String,
    pub redaction_counts: BTreeMap<String, u64>,
    pub injection_suspected: bool,
    pub replayed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionExportStatus {
    Live,
    Expired,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionExportAccessVia {
    Owner,
    Admin,
    Grant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportOwner {
    pub id: String,
    pub email: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportSummaryStats {
    pub messages: u64,
    pub parts: u64,
    pub tool_calls: u64,
    pub diffs: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportProducer {
    pub surface: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceCounts {
    pub users: u64,
    pub roles: u64,
    pub departments: u64,
    pub access: ExportAccess,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportPermissions {
    pub via: Option<SessionExportAccessVia>,
    pub read_content: bool,
    pub update: bool,
    pub revoke: bool,
    pub delete: bool,
    pub legal_hold: bool,
    pub access_log: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportSummary {
    pub id: String,
    pub title: String,
    pub tag: Option<String>,
    pub purpose: ExportPurpose,
    pub origin: String,
    pub owner: Option<SessionExportOwner>,
    pub status: SessionExportStatus,
    pub legal_hold: bool,
    pub injection_suspected: bool,
    pub created_at: String,
    pub expires_at: String,
    pub revoked_at: Option<String>,
    pub bundle_bytes: u64,
    pub stats: SessionExportSummaryStats,
    pub producer: SessionExportProducer,
    pub redaction_counts: BTreeMap<String, u64>,
    pub audience: SessionExportAudienceCounts,
    pub permissions: SessionExportPermissions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportList {
    pub data: Vec<SessionExportSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceUser {
    pub id: String,
    pub display_name: String,
    pub email: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceRole {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceDepartment {
    pub id: String,
    pub name: String,
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceCandidates {
    pub users: Vec<SessionExportAudienceUser>,
    pub roles: Vec<SessionExportAudienceRole>,
    pub departments: Vec<SessionExportAudienceDepartment>,
    pub support_roles: Vec<SessionExportAudienceRole>,
    pub audience: SessionExportAudienceFlags,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportRevocation {
    pub id: String,
    pub revoked: bool,
    pub revoked_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceFlags {
    pub users: bool,
    pub roles: bool,
    pub departments: bool,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportPolicy {
    pub enabled: bool,
    pub max_bundle_bytes: u64,
    pub default_ttl_days: u64,
    pub max_ttl_days: u64,
    pub allowed_purposes: Vec<ExportPurpose>,
    pub audience: SessionExportAudienceFlags,
    pub support_role_ids: Vec<String>,
    pub include_reasoning: bool,
    pub tool_output: ToolOutputMode,
    pub secret_handling: String,
    pub owner_can_delete: bool,
    pub admin_content_access: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportPolicyStatus {
    pub policy: SessionExportPolicy,
    pub available: bool,
}
