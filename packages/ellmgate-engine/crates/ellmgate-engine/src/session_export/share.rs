use serde::{Deserialize, Serialize};
use serde_json::json;

use super::bundle::Bundle;
use super::policy::{Policy, Purpose};
use super::wire::{SessionExportUpload, ShareRequest};
use crate::api_errors::{ApiError, ErrorCode};

const MAX_AUDIENCE_USERS: usize = 200;
const MAX_AUDIENCE_ROLES: usize = 100;
const MAX_AUDIENCE_DEPARTMENTS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Access {
    #[default]
    View,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct DepartmentAudience {
    pub id: String,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Audience {
    #[serde(default)]
    pub users: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub departments: Vec<DepartmentAudience>,
    #[serde(default)]
    pub access: Access,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ExportRequest {
    pub preview_id: String,
    #[serde(default)]
    pub purpose: Option<Purpose>,
    #[serde(default)]
    pub ttl_days: Option<u32>,
    #[serde(default)]
    pub audience: Audience,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewRequest {
    pub surface: super::bundle::Surface,
    #[serde(default)]
    pub tag: Option<String>,
}

pub(crate) fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn validate_audience(audience: &Audience, policy: &Policy) -> Result<(), ApiError> {
    if audience.users.len() > MAX_AUDIENCE_USERS
        || audience.roles.len() > MAX_AUDIENCE_ROLES
        || audience.departments.len() > MAX_AUDIENCE_DEPARTMENTS
    {
        return Err(ApiError::invalid_request(
            "audience",
            "The audience is too large",
        ));
    }
    let ids_valid = audience.users.iter().all(|id| is_uuid(id))
        && audience.roles.iter().all(|id| is_uuid(id))
        && audience.departments.iter().all(|dept| is_uuid(&dept.id));
    if !ids_valid {
        return Err(ApiError::invalid_request(
            "audience",
            "Audience entries must be identifiers",
        ));
    }
    if (!policy.audience.users && !audience.users.is_empty())
        || (!policy.audience.roles && !audience.roles.is_empty())
        || (!policy.audience.departments && !audience.departments.is_empty())
        || (!policy.audience.include_sub_departments
            && audience
                .departments
                .iter()
                .any(|entry| entry.include_sub_departments))
    {
        return Err(ApiError::invalid_request(
            "audience",
            "Your administrator does not allow sharing with that kind of audience",
        ));
    }
    Ok(())
}

pub(crate) fn validate_request(
    request: &ExportRequest,
    policy: &Policy,
) -> Result<Purpose, ApiError> {
    let purpose = request.purpose.unwrap_or(Purpose::Colleague);
    if !policy.allows_purpose(purpose) {
        return Err(ApiError::new(ErrorCode::PurposeNotAllowed));
    }
    if let Some(days) = request.ttl_days
        && !(1..=policy.max_ttl_days).contains(&days)
    {
        return Err(ApiError::invalid_request(
            "ttlDays",
            "Expiry is outside the range your administrator allows",
        )
        .with_detail("maximum", json!(policy.max_ttl_days)));
    }
    validate_audience(&request.audience, policy)?;
    Ok(purpose)
}

pub(crate) fn envelope(
    bundle: &Bundle,
    purpose: Purpose,
    ttl_days: Option<u32>,
    audience: &Audience,
) -> Result<Vec<u8>, ApiError> {
    let audience = match purpose {
        Purpose::Support => Audience {
            access: audience.access,
            ..Audience::default()
        },
        _ => audience.clone(),
    };
    serde_json::to_vec(&SessionExportUpload {
        bundle,
        share: ShareRequest {
            purpose,
            audience: &audience,
            ttl_days,
        },
    })
    .map_err(|_| ApiError::new(ErrorCode::InternalError))
}
