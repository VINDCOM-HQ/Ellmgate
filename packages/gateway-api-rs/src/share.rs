use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::common::{Instant, is_false};

pub const MAX_SHARE_USERS: usize = 200;
pub const MAX_SHARE_ROLES: usize = 100;
pub const MAX_SHARE_DEPARTMENTS: usize = 100;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum SharePurpose {
    #[default]
    Colleague,
    Support,
    Archive,
}

impl SharePurpose {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Colleague => "colleague",
            Self::Support => "support",
            Self::Archive => "archive",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "colleague" => Some(Self::Colleague),
            "support" => Some(Self::Support),
            "archive" => Some(Self::Archive),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DepartmentGrant {
    pub id: Uuid,
    #[serde(default)]
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareGrants {
    #[serde(default)]
    #[cfg_attr(feature = "schema", schemars(length(max = 200)))]
    pub users: Vec<Uuid>,
    #[serde(default)]
    #[cfg_attr(feature = "schema", schemars(length(max = 100)))]
    pub roles: Vec<Uuid>,
    #[serde(default)]
    #[cfg_attr(feature = "schema", schemars(length(max = 100)))]
    pub departments: Vec<DepartmentGrant>,
}

impl ShareGrants {
    #[must_use]
    pub fn within_limits(&self) -> bool {
        self.users.len() <= MAX_SHARE_USERS
            && self.roles.len() <= MAX_SHARE_ROLES
            && self.departments.len() <= MAX_SHARE_DEPARTMENTS
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.users.is_empty() && self.roles.is_empty() && self.departments.is_empty()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateShareRequest {
    pub grants: ShareGrants,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "schema", schemars(range(min = 1, max = 3650)))]
    pub ttl_days: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<SharePurpose>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShareInfo {
    pub share_id: Uuid,
    pub export_id: Uuid,
    pub purpose: SharePurpose,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SharedMessage {
    pub role: crate::sessions::MessageRole,
    pub content: String,
    pub created_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShareProvenance {
    pub owner_display_name: Option<String>,
    pub purpose: SharePurpose,
    pub shared_at: Instant,
    pub expires_at: Instant,
    pub via: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SharedView {
    pub title: String,
    pub shared: bool,
    pub provenance: ShareProvenance,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareAudienceQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AudienceUser {
    pub id: Uuid,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AudienceRole {
    pub id: Uuid,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AudienceDepartment {
    pub id: Uuid,
    pub name: String,
    #[serde(default)]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AudienceKinds {
    pub users: bool,
    pub roles: bool,
    pub departments: bool,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SharePolicySummary {
    pub enabled: bool,
    pub default_ttl_days: u32,
    pub max_ttl_days: u32,
    pub allowed_purposes: Vec<SharePurpose>,
    pub audience: AudienceKinds,
    pub support_role_ids: Vec<Uuid>,
    #[serde(default)]
    pub owner_can_download: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AudienceCandidates {
    pub users: Vec<AudienceUser>,
    pub roles: Vec<AudienceRole>,
    pub departments: Vec<AudienceDepartment>,
    pub support_roles: Vec<AudienceRole>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShareAudienceResponse {
    pub users: Vec<AudienceUser>,
    pub roles: Vec<AudienceRole>,
    pub departments: Vec<AudienceDepartment>,
    pub support_roles: Vec<AudienceRole>,
    pub policy: SharePolicySummary,
}

impl SharePolicySummary {
    #[must_use]
    pub fn any_audience_kind(&self) -> bool {
        self.audience.users || self.audience.roles || self.audience.departments
    }

    #[must_use]
    pub fn purpose_reaches_someone(&self, purpose: SharePurpose) -> bool {
        match purpose {
            SharePurpose::Support => !self.support_role_ids.is_empty(),
            SharePurpose::Colleague | SharePurpose::Archive => self.any_audience_kind(),
        }
    }

    #[must_use]
    pub fn sharing_allowed(&self) -> bool {
        self.enabled
            && self
                .allowed_purposes
                .iter()
                .any(|purpose| self.purpose_reaches_someone(*purpose))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SharePolicyView {
    pub sharing_allowed: bool,
    pub download_allowed: bool,
    pub policy: SharePolicySummary,
}

impl From<SharePolicySummary> for SharePolicyView {
    fn from(policy: SharePolicySummary) -> Self {
        Self {
            sharing_allowed: policy.sharing_allowed(),
            download_allowed: policy.owner_can_download,
            policy,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum ShareAudienceKind {
    User,
    Role,
    Department,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShareAudienceEntry {
    pub kind: ShareAudienceKind,
    pub id: Uuid,
    pub name: Option<String>,
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ShareAccess {
    pub share_id: Uuid,
    pub export_id: Uuid,
    pub purpose: SharePurpose,
    pub shared_at: Instant,
    pub expires_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub legal_hold: bool,
    pub audience: Vec<ShareAudienceEntry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateShareRequest {
    pub grants: ShareGrants,
}
