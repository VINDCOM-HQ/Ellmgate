use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::common::Instant;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SealedContentSessionStatus {
    pub session_id: Uuid,
    pub title_unavailable: bool,
    pub tags_unavailable: bool,
    pub unavailable_message_count: u32,
    pub unavailable_attachment_count: u32,
}

impl SealedContentSessionStatus {
    #[must_use]
    pub fn is_affected(&self) -> bool {
        self.title_unavailable
            || self.tags_unavailable
            || self.unavailable_message_count > 0
            || self.unavailable_attachment_count > 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SealedContentReport {
    pub scanned_at: Instant,
    pub sessions_scanned: u32,
    pub folders_scanned: u32,
    pub sessions_affected: u32,
    pub folders_affected: u32,
    pub messages_unavailable: u32,
    pub attachments_unavailable: u32,
    pub affected_session_ids: Vec<Uuid>,
    pub session_ids_truncated: bool,
    pub sessions: Vec<SealedContentSessionStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SealedContentPurgeResult {
    pub sessions_purged: u32,
    pub purged_session_ids: Vec<Uuid>,
    pub session_ids_truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PurgeUnavailableRequest {
    #[serde(default)]
    pub session_ids: Vec<Uuid>,
    #[serde(default)]
    pub purge_all_unavailable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResealTitleRequest {
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SealedTitle {
    pub title: String,
}
