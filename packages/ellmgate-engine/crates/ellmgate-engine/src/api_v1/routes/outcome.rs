use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderValue};
use axum::response::Response;
use ellmgate_engine_api::version::CLIENT_HEADER;
use serde::Serialize;
use serde_json::Value;

use crate::api_errors::{ApiError, ApiResult, ErrorCode};

const BODY_LIMIT: usize = 64 * 1024 * 1024;

pub(crate) fn session_in_workspace(
    state: &crate::AppState,
    workspace: &crate::api_v1::extract::Workspace,
    session_id: &str,
) -> ApiResult<()> {
    state.storage.repository()?;
    crate::session::session_record(state, workspace.as_str(), session_id)
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("session"))
}

pub(crate) fn not_on_policy_hold(
    state: &crate::AppState,
    workspace: &crate::api_v1::extract::Workspace,
    session_id: &str,
) -> ApiResult<()> {
    if crate::policy_block::acknowledgement_pending(state, workspace.as_str(), session_id) {
        return Err(ApiError::new(ErrorCode::PolicyHold));
    }
    Ok(())
}

pub(crate) fn known_id(
    value: Option<&str>,
    kind: crate::ids::IdKind,
    field: &'static str,
) -> ApiResult<()> {
    match value {
        Some(value) => Ok(crate::ids::require(value, kind, field)?),
        None => Ok(()),
    }
}

pub(crate) fn proposed_id(
    value: Option<&str>,
    kind: crate::ids::IdKind,
    field: &'static str,
) -> ApiResult<()> {
    known_id(value, kind, field)?;
    match value {
        Some(value) if !crate::ids::within_clock_skew(value, crate::clock::now_ms()) => {
            Err(crate::ids::InvalidId::new(field).into())
        }
        _ => Ok(()),
    }
}

pub(crate) fn body_of<T: Serialize>(input: &T) -> ApiResult<Bytes> {
    serde_json::to_vec(input)
        .map(Bytes::from)
        .map_err(|_| ApiError::new(ErrorCode::InternalError))
}

pub(crate) fn forwarded(headers: &HeaderMap, workspace: &str) -> HeaderMap {
    let mut forwarded = HeaderMap::new();
    if let Some(client) = headers.get(CLIENT_HEADER) {
        forwarded.insert(CLIENT_HEADER, client.clone());
    }
    let encoded = crate::api_v1::workspace_header::encode(workspace);
    if let Ok(value) = HeaderValue::from_str(&encoded) {
        forwarded.insert(crate::api_v1::workspace_header::WORKSPACE_HEADER, value);
    }
    forwarded
}

pub(crate) async fn outcome(response: Response) -> ApiResult<Value> {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), BODY_LIMIT)
        .await
        .map_err(|_| ApiError::new(ErrorCode::InternalError))?;
    if !status.is_success() {
        return Err(crate::api_v1::envelope::from_house_reply(status, &bytes));
    }
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| ApiError::new(ErrorCode::InternalError))
}
