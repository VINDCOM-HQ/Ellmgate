use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub use ellmgate_gateway_api::share::{
    AudienceCandidates, ShareAudienceEntry, ShareAudienceResponse, ShareGrants, SharePolicySummary,
    SharePurpose,
};

pub const MAX_TITLE_CHARS: usize = 200;
pub const MAX_TTL_DAYS: u32 = 3650;
pub const MAX_GROUPS: usize = 500;
pub const MAX_GROUP_CHARS: usize = 256;
pub const MAX_EMAIL_CHARS: usize = 320;
pub const MAX_SUBJECT_CHARS: usize = 256;
pub const MAX_AUDIENCE_QUERY_CHARS: usize = 100;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportPrincipal {
    pub subject: String,
    pub email: String,
    pub groups: Vec<String>,
}

impl SessionExportPrincipal {
    #[must_use]
    pub fn new(subject: Uuid, email: Option<&str>, groups: &[String]) -> Self {
        let email = email
            .filter(|value| value.chars().count() <= MAX_EMAIL_CHARS)
            .unwrap_or_default()
            .to_string();
        let groups = groups
            .iter()
            .filter(|group| !group.is_empty() && group.chars().count() <= MAX_GROUP_CHARS)
            .take(MAX_GROUPS)
            .cloned()
            .collect();
        Self {
            subject: subject.to_string(),
            email,
            groups,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportRegisterRequest {
    pub owner_subject: String,
    pub owner_email: String,
    pub groups: Vec<String>,
    pub title: String,
    pub purpose: SharePurpose,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_days: Option<u32>,
    pub audience: ShareGrants,
}

impl SessionExportRegisterRequest {
    #[must_use]
    pub fn new(
        owner: SessionExportPrincipal,
        title: String,
        purpose: SharePurpose,
        ttl_days: Option<u32>,
        audience: ShareGrants,
    ) -> Self {
        Self {
            owner_subject: owner.subject,
            owner_email: owner.email,
            groups: owner.groups,
            title,
            purpose,
            ttl_days,
            audience,
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExportRegistration {
    pub export_id: Uuid,
    pub owner_user_id: Uuid,
    pub purpose: SharePurpose,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct SessionExportAuthorization {
    pub export_id: Uuid,
    pub allowed: bool,
    pub via: String,
    pub owner_user_id: Uuid,
    pub purpose: SharePurpose,
    pub expires_at: DateTime<Utc>,
    #[serde(default)]
    pub owner_display_name: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionExportStatus {
    Live,
    Expired,
    Revoked,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExportAudienceView {
    pub export_id: Uuid,
    pub purpose: SharePurpose,
    pub status: SessionExportStatus,
    pub expires_at: DateTime<Utc>,
    pub legal_hold: bool,
    pub audience: Vec<ShareAudienceEntry>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionExportAudienceUpdate {
    pub audience: ShareGrants,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionExportAudienceChange {
    Updated(SessionExportAudienceView),
    NotFound,
    LegalHold,
    Inactive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionExportDeletion {
    Deleted,
    NotFound,
    LegalHold,
    Refused { status: u16 },
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_gateway_api::share::{DepartmentGrant, MAX_SHARE_USERS};

    #[test]
    fn the_register_body_matches_the_console_contract() {
        let owner = SessionExportPrincipal::new(
            Uuid::nil(),
            Some("owner@example.com"),
            &["g1".to_string()],
        );
        let body = SessionExportRegisterRequest::new(
            owner,
            "Title".to_string(),
            SharePurpose::Colleague,
            Some(7),
            ShareGrants {
                users: vec![Uuid::nil()],
                roles: vec![],
                departments: vec![DepartmentGrant {
                    id: Uuid::nil(),
                    include_sub_departments: true,
                }],
            },
        );
        let value = serde_json::to_value(&body).unwrap_or_default();
        assert!(
            value.get("tenantDirectoryId").is_none(),
            "the console derives the tenant; it is never on the wire"
        );
        assert_eq!(value["ownerSubject"], Uuid::nil().to_string());
        assert_eq!(value["ownerEmail"], "owner@example.com");
        assert_eq!(value["purpose"], "colleague");
        assert_eq!(value["ttlDays"], 7);
        assert_eq!(
            value["audience"]["departments"][0]["includeSubDepartments"],
            true
        );
    }

    #[test]
    fn principal_drops_oversized_email_and_groups() {
        let long_email = "a".repeat(MAX_EMAIL_CHARS + 1);
        let groups = vec![
            "".to_string(),
            "x".repeat(MAX_GROUP_CHARS + 1),
            "ok".to_string(),
        ];
        let principal = SessionExportPrincipal::new(Uuid::nil(), Some(&long_email), &groups);
        assert_eq!(principal.email, "");
        assert_eq!(principal.groups, vec!["ok".to_string()]);
    }

    #[test]
    fn a_viewer_principal_carries_no_tenant() {
        let viewer = SessionExportPrincipal::new(Uuid::nil(), None, &[]);
        let value = serde_json::to_value(&viewer).unwrap_or_default();
        assert_eq!(
            value.as_object().map(|object| object.len()),
            Some(3),
            "{value}"
        );
        assert!(value.get("tenantDirectoryId").is_none());
    }

    #[test]
    fn the_audience_update_body_carries_only_the_audience() {
        let body = SessionExportAudienceUpdate {
            audience: ShareGrants {
                users: vec![Uuid::nil()],
                roles: vec![],
                departments: vec![],
            },
        };
        let value = serde_json::to_value(&body).unwrap_or_default();
        assert_eq!(value.as_object().map(serde_json::Map::len), Some(1));
        assert_eq!(value["audience"]["users"][0], Uuid::nil().to_string());
    }

    #[test]
    fn the_audience_view_refuses_unknown_fields_and_reads_entries() {
        let raw = serde_json::json!({
            "exportId": Uuid::nil(),
            "purpose": "colleague",
            "status": "revoked",
            "expiresAt": "2026-11-16T09:30:00.000Z",
            "legalHold": false,
            "audience": [{"kind": "department", "id": Uuid::nil(), "name": "Platform", "email": null, "includeSubDepartments": true}]
        });
        let view: SessionExportAudienceView =
            serde_json::from_value(raw.clone()).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(view.status, SessionExportStatus::Revoked);
        assert!(view.audience[0].include_sub_departments);
        let mut widened = raw;
        widened["tenantId"] = serde_json::json!("x");
        assert!(serde_json::from_value::<SessionExportAudienceView>(widened).is_err());
    }

    #[test]
    fn audience_rejects_unknown_fields() {
        let parsed: std::result::Result<ShareGrants, _> =
            serde_json::from_str(r#"{"users":[],"everyone":true}"#);
        assert!(parsed.is_err());
    }

    #[test]
    fn audience_limits_are_enforced() {
        let audience = ShareGrants {
            users: vec![Uuid::nil(); MAX_SHARE_USERS + 1],
            roles: vec![],
            departments: vec![],
        };
        assert!(!audience.within_limits());
    }
}
