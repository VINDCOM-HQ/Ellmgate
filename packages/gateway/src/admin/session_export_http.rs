use reqwest::StatusCode;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tracing::warn;
use uuid::Uuid;

use crate::error::{BadRequestInfo, ForbiddenReason, GatewayError, Result};
use crate::http_body_limit::read_body_capped;
use gateway_core::session_export::{
    SessionExportAudienceChange, SessionExportAudienceUpdate, SessionExportAudienceView,
    SessionExportAuthorization, SessionExportDeletion, SessionExportPrincipal,
    SessionExportRegisterRequest, SessionExportRegistration, ShareAudienceResponse, ShareGrants,
    SharePolicySummary,
};

const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_CONSOLE_MESSAGE_CHARS: usize = 300;
const SESSION_EXPORTS_DISABLED_CODE: &str = "session_exports_disabled";
const INVALID_REQUEST_CODE: &str = "invalid_request";
const LEGAL_HOLD_CODE: &str = "legal_hold";
const EXPORT_INACTIVE_CODE: &str = "export_inactive";
pub(super) const USER_DISABLED_CODE: &str = "user_disabled";
pub(super) const TENANT_DISABLED_CODE: &str = "tenant_disabled";
const PURPOSE_NOT_ALLOWED_CODE: &str = "purpose_not_allowed";
const PURPOSE_NOT_ALLOWED: gateway_core::service_refusal::ServiceRefusal =
    gateway_core::service_refusal::ServiceRefusal::new(
        StatusCode::FORBIDDEN,
        "forbidden",
        "Your organisation's session export policy does not allow this purpose.",
    );

pub(super) struct ConsoleEndpoint<'a> {
    pub http: &'a reqwest::Client,
    pub base_url: &'a str,
    pub bearer: String,
}

#[derive(Deserialize)]
struct DataEnvelope<T> {
    data: T,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct ConsoleIssue {
    path: String,
    message: String,
}

#[derive(Default)]
struct ConsoleError {
    code: Option<String>,
    issues: Vec<ConsoleIssue>,
}

fn console_issues(
    details: Option<&serde_json::Map<String, serde_json::Value>>,
) -> Vec<ConsoleIssue> {
    details
        .and_then(|details| details.get("issues"))
        .and_then(serde_json::Value::as_array)
        .map(|issues| {
            issues
                .iter()
                .filter_map(|issue| {
                    Some(ConsoleIssue {
                        path: issue.get("path")?.as_str()?.to_string(),
                        message: issue.get("message")?.as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

impl ConsoleError {
    fn decode(body: &[u8]) -> Self {
        ellmgate_engine_api::errors::ErrorResponse::decode(body)
            .map(|refusal| Self {
                issues: console_issues(refusal.error.details.as_ref()),
                code: Some(refusal.error.code),
            })
            .unwrap_or_default()
    }

    fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }
}

#[derive(Deserialize)]
struct PolicyEnvelope {
    policy: ConsoleSharePolicy,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleAudienceKinds {
    users: bool,
    roles: bool,
    departments: bool,
    include_sub_departments: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleSharePolicy {
    enabled: bool,
    default_ttl_days: u32,
    max_ttl_days: u32,
    allowed_purposes: Vec<gateway_core::session_export::SharePurpose>,
    audience: ConsoleAudienceKinds,
    support_role_ids: Vec<Uuid>,
    #[serde(default)]
    owner_can_download: bool,
}

impl From<ConsoleSharePolicy> for SharePolicySummary {
    fn from(policy: ConsoleSharePolicy) -> Self {
        Self {
            enabled: policy.enabled,
            default_ttl_days: policy.default_ttl_days,
            max_ttl_days: policy.max_ttl_days,
            allowed_purposes: policy.allowed_purposes,
            audience: ellmgate_gateway_api::share::AudienceKinds {
                users: policy.audience.users,
                roles: policy.audience.roles,
                departments: policy.audience.departments,
                include_sub_departments: policy.audience.include_sub_departments,
            },
            support_role_ids: policy.support_role_ids,
            owner_can_download: policy.owner_can_download,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleAudienceCandidates {
    users: Vec<ellmgate_gateway_api::share::AudienceUser>,
    roles: Vec<ellmgate_gateway_api::share::AudienceRole>,
    departments: Vec<ellmgate_gateway_api::share::AudienceDepartment>,
    support_roles: Vec<ellmgate_gateway_api::share::AudienceRole>,
}

fn unavailable(operation: &'static str) -> impl FnOnce(reqwest::Error) -> GatewayError {
    move |error| {
        warn!(operation, error = %error, "admin-console session export call failed");
        GatewayError::AdminConsoleUnavailable
    }
}

async fn read_json<T: DeserializeOwned>(
    response: reqwest::Response,
    operation: &'static str,
) -> Result<T> {
    let body = read_body_capped(response, MAX_RESPONSE_BYTES)
        .await
        .map_err(|error| {
            warn!(operation, error = %error, "admin-console session export body unreadable");
            GatewayError::AdminConsoleUnavailable
        })?;
    serde_json::from_slice::<DataEnvelope<T>>(&body)
        .map(|envelope| envelope.data)
        .map_err(|error| {
            warn!(operation, error = %error, "admin-console session export body malformed");
            GatewayError::AdminConsoleUnavailable
        })
}

async fn read_console_error(response: reqwest::Response) -> ConsoleError {
    match read_body_capped(response, MAX_RESPONSE_BYTES).await {
        Ok(body) => ConsoleError::decode(&body),
        Err(_) => ConsoleError::default(),
    }
}

fn client_safe_text(raw: &str) -> String {
    raw.chars()
        .filter(|character| !character.is_control())
        .take(MAX_CONSOLE_MESSAGE_CHARS)
        .collect()
}

fn relayed_issue(error: &ConsoleError) -> Option<GatewayError> {
    let issue = error.issues.first()?;
    let message = client_safe_text(&issue.message);
    if message.trim().is_empty() {
        return None;
    }
    Some(GatewayError::BadRequest(BadRequestInfo::with_param(
        message,
        client_safe_text(&issue.path),
    )))
}

fn rejection(status: StatusCode, error: ConsoleError, operation: &'static str) -> GatewayError {
    let refused = match (status, error.code()) {
        (
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY,
            Some(INVALID_REQUEST_CODE),
        ) => relayed_issue(&error),
        (StatusCode::UNAUTHORIZED, _) => Some(GatewayError::Unauthenticated),
        (StatusCode::FORBIDDEN, Some(SESSION_EXPORTS_DISABLED_CODE)) => Some(
            GatewayError::Forbidden(ForbiddenReason::SessionExportsDisabled),
        ),
        (StatusCode::FORBIDDEN, Some(PURPOSE_NOT_ALLOWED_CODE)) => {
            Some(GatewayError::Refused(PURPOSE_NOT_ALLOWED))
        }
        (StatusCode::FORBIDDEN, Some(USER_DISABLED_CODE)) => {
            Some(GatewayError::Forbidden(ForbiddenReason::UserDisabled))
        }
        (StatusCode::FORBIDDEN, Some(TENANT_DISABLED_CODE)) => {
            Some(GatewayError::Forbidden(ForbiddenReason::TenantDisabled))
        }
        (StatusCode::NOT_FOUND, _) => Some(GatewayError::NotFound),
        (StatusCode::TOO_MANY_REQUESTS, _) => Some(GatewayError::RateLimited),
        _ => None,
    };
    refused.unwrap_or_else(|| {
        warn!(operation, status = %status, code = ?error.code(), "admin-console session export call rejected");
        GatewayError::AdminConsoleUnavailable
    })
}

fn export_url(endpoint: &ConsoleEndpoint<'_>, export_id: Option<Uuid>, suffix: &str) -> String {
    match export_id {
        Some(id) => format!(
            "{}/internal/v1/gateway/session-exports/{id}{suffix}",
            endpoint.base_url
        ),
        None => format!(
            "{}/internal/v1/gateway/session-exports{suffix}",
            endpoint.base_url
        ),
    }
}

pub(super) async fn register(
    endpoint: ConsoleEndpoint<'_>,
    request: &SessionExportRegisterRequest,
) -> Result<SessionExportRegistration> {
    let response =
        crate::request_correlation::house(endpoint.http.post(export_url(&endpoint, None, "")))
            .header("authorization", &endpoint.bearer)
            .header(
                crate::usage_delivery::IDEMPOTENCY_KEY_HEADER,
                super::http_support::fresh_ingest_key(),
            )
            .json(request)
            .send()
            .await
            .map_err(unavailable("register"))?;
    let status = response.status();
    if status.is_success() {
        return read_json(response, "register").await;
    }
    Err(rejection(
        status,
        read_console_error(response).await,
        "register",
    ))
}

pub(super) async fn authorize(
    endpoint: ConsoleEndpoint<'_>,
    export_id: Uuid,
    viewer: &SessionExportPrincipal,
) -> Result<Option<SessionExportAuthorization>> {
    let response = crate::request_correlation::house(endpoint.http.post(export_url(
        &endpoint,
        Some(export_id),
        "/access-checks",
    )))
    .header("authorization", &endpoint.bearer)
    .json(viewer)
    .send()
    .await
    .map_err(unavailable("authorize"))?;
    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(GatewayError::RateLimited);
    }
    if !status.is_success() {
        warn!(status = %status, "admin-console session export authorize rejected");
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    let decision: SessionExportAuthorization = read_json(response, "authorize").await?;
    if decision.allowed && decision.export_id == export_id {
        Ok(Some(decision))
    } else {
        Ok(None)
    }
}

pub(super) async fn delete(
    endpoint: ConsoleEndpoint<'_>,
    export_id: Uuid,
    actor: &SessionExportPrincipal,
) -> Result<SessionExportDeletion> {
    let response = crate::request_correlation::house(endpoint.http.delete(export_url(
        &endpoint,
        Some(export_id),
        "",
    )))
    .header("authorization", &endpoint.bearer)
    .header("x-user-subject", actor.subject.as_str())
    .header("x-user-groups", actor.groups.join(","))
    .send()
    .await
    .map_err(unavailable("delete"))?;
    let status = response.status();
    if status.is_success() {
        return Ok(SessionExportDeletion::Deleted);
    }
    if status == StatusCode::NOT_FOUND {
        return Ok(SessionExportDeletion::NotFound);
    }
    let error = read_console_error(response).await;
    if status == StatusCode::CONFLICT && error.code() == Some(LEGAL_HOLD_CODE) {
        return Ok(SessionExportDeletion::LegalHold);
    }
    warn!(status = %status, code = ?error.code(), "admin-console session export delete rejected");
    if refused_for_this_export(status) {
        return Ok(SessionExportDeletion::Refused {
            status: status.as_u16(),
        });
    }
    Err(GatewayError::AdminConsoleUnavailable)
}

fn refused_for_this_export(status: StatusCode) -> bool {
    status.is_client_error()
        && !matches!(
            status,
            StatusCode::UNAUTHORIZED | StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS
        )
}

fn owner_request(
    endpoint: &ConsoleEndpoint<'_>,
    builder: reqwest::RequestBuilder,
    owner: &SessionExportPrincipal,
) -> reqwest::RequestBuilder {
    crate::request_correlation::house(builder)
        .header("authorization", &endpoint.bearer)
        .header("x-user-subject", owner.subject.as_str())
        .header("x-user-groups", owner.groups.join(","))
}

fn matching_view(
    view: SessionExportAudienceView,
    export_id: Uuid,
    operation: &'static str,
) -> Result<SessionExportAudienceView> {
    if view.export_id == export_id {
        return Ok(view);
    }
    warn!(
        operation,
        "admin-console session export audience named another export"
    );
    Err(GatewayError::AdminConsoleUnavailable)
}

pub(super) async fn access(
    endpoint: ConsoleEndpoint<'_>,
    export_id: Uuid,
    owner: &SessionExportPrincipal,
) -> Result<Option<SessionExportAudienceView>> {
    let url = export_url(&endpoint, Some(export_id), "/audience");
    let response = owner_request(&endpoint, endpoint.http.get(url), owner)
        .send()
        .await
        .map_err(unavailable("access"))?;
    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if status.is_success() {
        let view = read_json(response, "access").await?;
        return matching_view(view, export_id, "access").map(Some);
    }
    Err(rejection(
        status,
        read_console_error(response).await,
        "access",
    ))
}

pub(super) async fn update_access(
    endpoint: ConsoleEndpoint<'_>,
    export_id: Uuid,
    owner: &SessionExportPrincipal,
    audience: &ShareGrants,
) -> Result<SessionExportAudienceChange> {
    let url = export_url(&endpoint, Some(export_id), "/audience");
    let body = SessionExportAudienceUpdate {
        audience: audience.clone(),
    };
    let response = owner_request(&endpoint, endpoint.http.patch(url), owner)
        .json(&body)
        .send()
        .await
        .map_err(unavailable("update_access"))?;
    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return Ok(SessionExportAudienceChange::NotFound);
    }
    if status.is_success() {
        let view = read_json(response, "update_access").await?;
        return matching_view(view, export_id, "update_access")
            .map(SessionExportAudienceChange::Updated);
    }
    let error = read_console_error(response).await;
    match (status, error.code()) {
        (StatusCode::CONFLICT, Some(LEGAL_HOLD_CODE)) => Ok(SessionExportAudienceChange::LegalHold),
        (StatusCode::CONFLICT, Some(EXPORT_INACTIVE_CODE)) => {
            Ok(SessionExportAudienceChange::Inactive)
        }
        _ => Err(rejection(status, error, "update_access")),
    }
}

pub(super) async fn policy(endpoint: ConsoleEndpoint<'_>) -> Result<SharePolicySummary> {
    let policy: PolicyEnvelope =
        caller_get(&endpoint, "/api/v1/session-export-policy", None, "policy").await?;
    Ok(policy.policy.into())
}

async fn caller_get<T: DeserializeOwned>(
    endpoint: &ConsoleEndpoint<'_>,
    path: &str,
    query: Option<&str>,
    operation: &'static str,
) -> Result<T> {
    let url = format!("{}{path}", endpoint.base_url);
    let request = crate::request_correlation::house(endpoint.http.get(url))
        .header("authorization", &endpoint.bearer);
    let request = match query {
        Some(value) => request.query(&[("query", value)]),
        None => request,
    };
    let response = request.send().await.map_err(unavailable(operation))?;
    let status = response.status();
    if status.is_success() {
        return read_json(response, operation).await;
    }
    Err(rejection(
        status,
        read_console_error(response).await,
        operation,
    ))
}

pub(super) async fn audience(
    endpoint: ConsoleEndpoint<'_>,
    query: &str,
) -> Result<ShareAudienceResponse> {
    let candidates: ConsoleAudienceCandidates = caller_get(
        &endpoint,
        "/api/v1/session-export-audience",
        Some(query),
        "audience_candidates",
    )
    .await?;
    let policy: PolicyEnvelope =
        caller_get(&endpoint, "/api/v1/session-export-policy", None, "policy").await?;
    Ok(ShareAudienceResponse {
        users: candidates.users,
        roles: candidates.roles,
        departments: candidates.departments,
        support_roles: candidates.support_roles,
        policy: policy.policy.into(),
    })
}

#[cfg(test)]
#[path = "session_export_http_wire_tests.rs"]
mod wire_tests;

#[cfg(test)]
#[path = "session_export_http_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_export_access_http_tests.rs"]
mod access_tests;
