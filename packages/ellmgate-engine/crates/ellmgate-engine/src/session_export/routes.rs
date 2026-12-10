use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use ellmgate_engine_api::session_export::{
    SessionExportAudienceCandidates, SessionExportList, SessionExportPreview, SessionExportReceipt,
    SessionExportRevocation, SessionExportSummary,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::build::{BuildError, BuildInput, build};
use super::bundle::{self, MEDIA_TYPE};
use super::console::{self, AUDIENCE_PATH, ConsoleReply, ConsoleRequest, EXPORTS_PATH};
use super::error::no_store;
use super::policy::{self, Policy};
use super::preview::{self, PREVIEW_TTL};
use super::sanitise::PathContext;
use super::share::{self, ExportRequest, PreviewRequest, is_uuid};
use super::wire;
use crate::AppState;
use crate::api_errors::{ApiError, ErrorCode};
use crate::api_v1::extract::V1Query;

const MAX_QUERY_CHARS: usize = 100;

fn ok<T: Serialize>(status: StatusCode, body: T) -> Response {
    no_store((status, crate::api_v1::body::data_body(body)).into_response())
}

fn page_ok(list: SessionExportList) -> Response {
    no_store((StatusCode::OK, Json(list)).into_response())
}

fn respond(result: Result<Response, ApiError>) -> Response {
    result.unwrap_or_else(|error| no_store(error.into_response()))
}

pub(crate) fn require_enabled(policy: Policy) -> Result<Policy, ApiError> {
    if policy.enabled {
        Ok(policy)
    } else {
        Err(ApiError::new(ErrorCode::SessionExportsDisabled))
    }
}

fn enabled_policy() -> Result<Policy, ApiError> {
    require_enabled(policy::current())
}

fn parse_json<T: serde::de::DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body)
        .map_err(|_| ApiError::invalid_request("", "The request body is not valid JSON"))
}

fn not_found() -> ApiError {
    ApiError::not_found("session_export")
}

fn read_session(state: &AppState, directory: &str, session_id: &str) -> Result<Value, ApiError> {
    crate::session::session_record(state, directory, session_id)
        .ok_or_else(|| ApiError::not_found("session"))
}

fn path_context(session: &Value, directory: &str) -> PathContext {
    let session_directory = session
        .get("directory")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or(directory)
        .to_string();
    let worktree = crate::project::worktree(&session_directory);
    PathContext::from_environment(&[&worktree, &session_directory, directory])
}

fn too_large(limit: &str, maximum: usize) -> ApiError {
    ApiError::new(ErrorCode::BundleTooLarge)
        .with_detail("limit", json!(limit))
        .with_detail("maximum", json!(maximum))
}

fn map_build_error(error: BuildError) -> ApiError {
    match error {
        BuildError::InvalidTag => ApiError::invalid_request(
            "tag",
            "Use lower-case letters, digits and hyphens, at most 64 characters",
        ),
        BuildError::TooManyMessages { limit } => too_large("messages", limit),
        BuildError::TooManyParts { limit } => too_large("parts", limit),
        BuildError::OverCap { limit, .. } => too_large("bytes", limit),
        BuildError::Unencodable(reason) => {
            tracing::warn!(reason = %reason, "a session export bundle could not be encoded");
            ApiError::new(ErrorCode::PreviewFailed)
        }
    }
}

async fn preview_inner(
    state: &AppState,
    session_id: &str,
    headers: &HeaderMap,
    body: &Bytes,
) -> Result<Response, ApiError> {
    let policy = enabled_policy()?;
    let request: PreviewRequest = parse_json(body)?;
    let directory = crate::config::request_directory(headers);
    let state = state.clone();
    let session_id = session_id.to_string();
    crate::blocking::spawn_blocking(move || {
        built_preview(&state, &session_id, &directory, &policy, request)
    })
    .await
    .map_err(|_| ApiError::new(ErrorCode::InternalError))?
}

fn built_preview(
    state: &AppState,
    session_id: &str,
    directory: &str,
    policy: &Policy,
    request: PreviewRequest,
) -> Result<Response, ApiError> {
    let session = read_session(state, directory, session_id)?;
    let messages = crate::session::assemble_messages(state, directory, session_id);
    let paths = path_context(&session, directory);
    let now_ms = crate::clock::now_ms();
    let built = build(BuildInput {
        session: &session,
        messages: &messages,
        policy,
        surface: request.surface,
        tag: request.tag,
        engine_version: &crate::config::version(),
        now_ms,
        paths: &paths,
    })
    .map_err(map_build_error)?;
    let ttl_ms = u64::try_from(PREVIEW_TTL.as_millis()).unwrap_or(u64::MAX);
    let draft = wire::preview_without_id(wire::PreviewParts {
        expires_at_ms: now_ms.saturating_add(ttl_ms),
        built: &built,
        policy,
    });
    let preview_id = preview::insert(session_id, built.bundle)
        .ok_or_else(|| ApiError::new(ErrorCode::PreviewFailed))?;
    Ok(ok(
        StatusCode::OK,
        SessionExportPreview {
            preview_id,
            ..draft
        },
    ))
}

pub async fn export_preview(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    respond(preview_inner(&state, &session_id, &headers, &body).await)
}

async fn export_inner(
    state: &AppState,
    session_id: &str,
    body: &Bytes,
) -> Result<Response, ApiError> {
    let policy = enabled_policy()?;
    let request: ExportRequest = parse_json(body)?;
    let purpose = share::validate_request(&request, &policy)?;
    let expired = || ApiError::new(ErrorCode::PreviewExpired);
    if !preview::is_valid_id(&request.preview_id) {
        return Err(expired());
    }
    let pending = preview::get(&request.preview_id, session_id).ok_or_else(expired)?;
    let envelope = share::envelope(
        &pending.bundle,
        purpose,
        request.ttl_days,
        &request.audience,
    )?;
    if envelope.len() > policy.bundle_cap() {
        return Err(too_large("bytes", policy.bundle_cap()));
    }
    let (status, reply) = console::send::<SessionExportReceipt>(
        state,
        ConsoleRequest {
            method: reqwest::Method::POST,
            path: EXPORTS_PATH.to_string(),
            body: Some((MEDIA_TYPE, envelope)),
            idempotency_key: Some(&request.preview_id),
        },
    )
    .await?;
    preview::remove(&request.preview_id);
    Ok(receipt(status, reply.data))
}

fn receipt(status: StatusCode, receipt: SessionExportReceipt) -> Response {
    if status != StatusCode::CREATED {
        return ok(status, receipt);
    }
    let id = receipt.id.clone();
    no_store(crate::api_v1::body::created(
        &["session-exports", id.as_str()],
        receipt,
    ))
}

pub async fn export_create(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    body: Bytes,
) -> Response {
    respond(export_inner(&state, &session_id, &body).await)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListQuery {
    pub(super) scope: Option<String>,
    pub(super) cursor: Option<String>,
    pub(super) limit: Option<u16>,
}

const MAX_LIST_LIMIT: u16 = 200;
const MAX_CURSOR_CHARS: usize = 512;

pub(super) fn list_path(query: ListQuery) -> Result<String, ApiError> {
    let scope = query.scope.unwrap_or_else(|| String::from("mine"));
    if !matches!(scope.as_str(), "mine" | "shared" | "all") {
        return Err(ApiError::invalid_request(
            "scope",
            "Use mine, shared or all",
        ));
    }
    let mut path = format!("{EXPORTS_PATH}?scope={scope}");
    if let Some(cursor) = query.cursor {
        let opaque = !cursor.is_empty()
            && cursor.len() <= MAX_CURSOR_CHARS
            && cursor
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        if !opaque {
            return Err(ApiError::invalid_request(
                "cursor",
                "The cursor is not valid",
            ));
        }
        path.push_str("&cursor=");
        path.push_str(&cursor);
    }
    if let Some(limit) = query.limit {
        if !(1..=MAX_LIST_LIMIT).contains(&limit) {
            return Err(ApiError::invalid_request(
                "limit",
                "Use a page size from 1 to 200",
            ));
        }
        path.push_str(&format!("&limit={limit}"));
    }
    Ok(path)
}

async fn list_inner(state: &AppState, query: ListQuery) -> Result<Response, ApiError> {
    enabled_policy()?;
    let path = list_path(query)?;
    let (_, reply) = console::send::<Vec<SessionExportSummary>>(
        state,
        ConsoleRequest {
            method: reqwest::Method::GET,
            path,
            body: None,
            idempotency_key: None,
        },
    )
    .await?;
    Ok(page_ok(list_from_reply(reply)))
}

pub(crate) fn list_from_reply(reply: ConsoleReply<Vec<SessionExportSummary>>) -> SessionExportList {
    SessionExportList {
        data: reply.data,
        next_cursor: reply.next_cursor,
    }
}

pub async fn export_list(
    State(state): State<AppState>,
    V1Query(query): V1Query<ListQuery>,
) -> Response {
    respond(list_inner(&state, query).await)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudienceQuery {
    query: Option<String>,
}

pub(crate) fn encode_query(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

async fn audience_inner(state: &AppState, query: AudienceQuery) -> Result<Response, ApiError> {
    enabled_policy()?;
    let q = query.query.unwrap_or_default();
    if q.chars().count() > MAX_QUERY_CHARS || bundle::has_control_characters(&q) {
        return Err(ApiError::invalid_request(
            "query",
            "Use at most 100 printable characters",
        ));
    }
    let (_, reply) = console::send::<SessionExportAudienceCandidates>(
        state,
        ConsoleRequest {
            method: reqwest::Method::GET,
            path: format!("{AUDIENCE_PATH}?query={}", encode_query(q.trim())),
            body: None,
            idempotency_key: None,
        },
    )
    .await?;
    Ok(ok(StatusCode::OK, reply.data))
}

pub async fn export_audience(
    State(state): State<AppState>,
    V1Query(query): V1Query<AudienceQuery>,
) -> Response {
    respond(audience_inner(&state, query).await)
}

async fn revoke_inner(state: &AppState, export_id: &str) -> Result<Response, ApiError> {
    enabled_policy()?;
    if !is_uuid(export_id) {
        return Err(not_found());
    }
    let (_, reply) = console::send::<SessionExportRevocation>(
        state,
        ConsoleRequest {
            method: reqwest::Method::POST,
            path: format!("{EXPORTS_PATH}/{export_id}/revocation"),
            body: None,
            idempotency_key: None,
        },
    )
    .await?;
    Ok(ok(StatusCode::OK, reply.data))
}

pub async fn export_revoke(
    State(state): State<AppState>,
    Path(export_id): Path<String>,
) -> Response {
    respond(revoke_inner(&state, &export_id).await)
}

pub async fn export_policy() -> Response {
    ok(
        StatusCode::OK,
        wire::policy_status(&policy::current(), console::is_available()),
    )
}
