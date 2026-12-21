use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use serde_json::Value;

use crate::AppState;
use crate::mcp_client::{CODE_POLICY_STALE, Inventory, refresh_inventory, snapshot};

const REVOCATION_TIMEOUT_MS: u64 = 30_000;
const MAX_SERVER_ID_BYTES: usize = 256;

const CODE_SERVER_UNKNOWN: &str = "mcp_server_unknown";
const CODE_SERVER_UNIDENTIFIED: &str = "mcp_server_unidentified";
const CODE_GATEWAY_UNREACHABLE: &str = "mcp_gateway_unreachable";
const CODE_GATEWAY_UNAUTHENTICATED: &str = "mcp_gateway_unauthenticated";
const CODE_REVOCATION_DENIED: &str = "mcp_revocation_denied";
const CODE_REVOCATION_RATE_LIMITED: &str = "mcp_revocation_rate_limited";
const CODE_REVOCATION_UNAVAILABLE: &str = "mcp_revocation_unavailable";
const CODE_REVOCATION_REJECTED: &str = "mcp_revocation_rejected";
const CODE_REVOCATION_UNUSABLE: &str = "mcp_revocation_unusable";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevocationFailure {
    PolicyStale,
    UnknownServer,
    ServerUnidentified,
    GatewayUnreachable,
    GatewayUnauthenticated,
    Denied,
    RateLimited,
    GatewayBusy,
    Rejected,
    Unusable,
}

impl RevocationFailure {
    pub const fn status(self) -> StatusCode {
        match self {
            Self::PolicyStale | Self::GatewayUnreachable | Self::GatewayBusy => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            Self::UnknownServer => StatusCode::NOT_FOUND,
            Self::ServerUnidentified => StatusCode::CONFLICT,
            Self::GatewayUnauthenticated => StatusCode::UNAUTHORIZED,
            Self::Denied => StatusCode::FORBIDDEN,
            Self::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            Self::Rejected | Self::Unusable => StatusCode::BAD_GATEWAY,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::PolicyStale => CODE_POLICY_STALE,
            Self::UnknownServer => CODE_SERVER_UNKNOWN,
            Self::ServerUnidentified => CODE_SERVER_UNIDENTIFIED,
            Self::GatewayUnreachable => CODE_GATEWAY_UNREACHABLE,
            Self::GatewayUnauthenticated => CODE_GATEWAY_UNAUTHENTICATED,
            Self::Denied => CODE_REVOCATION_DENIED,
            Self::RateLimited => CODE_REVOCATION_RATE_LIMITED,
            Self::GatewayBusy => CODE_REVOCATION_UNAVAILABLE,
            Self::Rejected => CODE_REVOCATION_REJECTED,
            Self::Unusable => CODE_REVOCATION_UNUSABLE,
        }
    }

    pub const fn message(self) -> &'static str {
        match self {
            Self::PolicyStale => {
                "The MCP policy could not be refreshed, so nothing was revoked. Try again shortly."
            }
            Self::UnknownServer => "No MCP server by that name is available to you.",
            Self::ServerUnidentified => {
                "This MCP server has no stable identity in your Ellmgate configuration, so its credential cannot be revoked. Ask your administrator to check it."
            }
            Self::GatewayUnreachable => {
                "The gateway could not be reached, so nothing was revoked. Check your connection and try again."
            }
            Self::GatewayUnauthenticated => {
                "Your gateway session is no longer valid. Sign in again, then revoke."
            }
            Self::Denied => "You are not permitted to revoke this credential.",
            Self::RateLimited => "Too many revocation attempts. Wait a minute, then try again.",
            Self::GatewayBusy => {
                "The credential could not be revoked right now. Try again shortly."
            }
            Self::Rejected => "The gateway did not accept this revocation request.",
            Self::Unusable => "The gateway did not confirm what it revoked.",
        }
    }
}

impl std::fmt::Display for RevocationFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.message())
    }
}

impl std::error::Error for RevocationFailure {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RevocationOutcome {
    pub server_name: String,
    pub credentials_revoked: u64,
}

const DEFAULT_PURPOSE: &str = "mcp_access";

type CredentialListing =
    ellmgate_gateway_api::common::Data<Vec<ellmgate_gateway_api::mcp::McpCredentialStatus>>;

fn stored_credentials(bytes: &[u8], mcp_server_id: &str) -> Result<u64, RevocationFailure> {
    let envelope = serde_json::from_slice::<CredentialListing>(bytes)
        .map_err(|_| RevocationFailure::Unusable)?;
    let count = envelope
        .data
        .iter()
        .filter(|connection| {
            connection.mcp_server_id == mcp_server_id && connection.purpose == DEFAULT_PURPOSE
        })
        .count();
    Ok(u64::try_from(count).unwrap_or(u64::MAX))
}

async fn send_to_gateway(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    token: &str,
) -> Result<reqwest::Response, RevocationFailure> {
    let request = crate::gateway_device::request(client, method, url, token)
        .map_err(|_| RevocationFailure::GatewayUnreachable)?;
    let Ok(response) = request
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_millis(REVOCATION_TIMEOUT_MS))
        .send()
        .await
    else {
        return Err(RevocationFailure::GatewayUnreachable);
    };
    let status = response.status();
    if !status.is_success() {
        crate::gateway_device::observe(status.as_u16(), response.headers());
        return Err(refusal_from_response(status));
    }
    Ok(response)
}

fn is_identity_label(candidate: &str) -> bool {
    !candidate.is_empty()
        && candidate.len() <= MAX_SERVER_ID_BYTES
        && candidate.bytes().all(|byte| byte.is_ascii_graphic())
}

pub fn resolve_mcp_server_id(config: &Value, server_name: &str) -> Option<String> {
    let candidate = config
        .get("mcp")?
        .get(server_name)?
        .get("mcpServerId")?
        .as_str()?
        .trim();
    is_identity_label(candidate).then(|| candidate.to_string())
}

pub(crate) fn encode_path_segment(raw: &str) -> String {
    let mut encoded = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(char::from(byte));
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

fn refusal_from_response(status: StatusCode) -> RevocationFailure {
    match status {
        StatusCode::UNAUTHORIZED => RevocationFailure::GatewayUnauthenticated,
        StatusCode::FORBIDDEN => RevocationFailure::Denied,
        StatusCode::TOO_MANY_REQUESTS => RevocationFailure::RateLimited,
        StatusCode::SERVICE_UNAVAILABLE => RevocationFailure::GatewayBusy,
        _ => RevocationFailure::Rejected,
    }
}

async fn send_revocation(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    inventory: &Inventory,
    config: &Value,
    server_name: &str,
) -> Result<RevocationOutcome, RevocationFailure> {
    if inventory.freshness().is_err() {
        return Err(RevocationFailure::PolicyStale);
    }
    let requested = server_name.trim();
    if requested.is_empty() || !inventory.knows_server(requested) {
        return Err(RevocationFailure::UnknownServer);
    }
    let mcp_server_id =
        resolve_mcp_server_id(config, requested).ok_or(RevocationFailure::ServerUnidentified)?;
    let Some(endpoint) = endpoint else {
        return Err(RevocationFailure::GatewayUnreachable);
    };

    let listing_url = format!("{}/api/v1/mcp-credentials", endpoint.base_url);
    let listing =
        send_to_gateway(client, reqwest::Method::GET, &listing_url, &endpoint.token).await?;
    let Ok(bytes) = listing.bytes().await else {
        return Err(RevocationFailure::GatewayUnreachable);
    };
    let credentials_revoked = stored_credentials(&bytes, &mcp_server_id)?;

    let url = format!(
        "{}/api/v1/mcp-servers/{}/credential",
        endpoint.base_url,
        encode_path_segment(&mcp_server_id)
    );
    send_to_gateway(client, reqwest::Method::DELETE, &url, &endpoint.token).await?;
    Ok(RevocationOutcome {
        server_name: requested.to_string(),
        credentials_revoked,
    })
}

pub async fn revoke_credential(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    inventory: &Inventory,
    config: &Value,
    server_name: &str,
) -> Result<RevocationOutcome, RevocationFailure> {
    let outcome = send_revocation(client, endpoint, inventory, config, server_name).await;
    match &outcome {
        Ok(revocation) => tracing::info!(
            server = %revocation.server_name,
            credentials_revoked = revocation.credentials_revoked,
            "mcp per-user credential revocation completed"
        ),
        Err(failure) => tracing::warn!(
            code = failure.code(),
            "mcp per-user credential could not be revoked"
        ),
    }
    outcome
}

impl From<RevocationFailure> for crate::api_errors::ApiError {
    fn from(failure: RevocationFailure) -> Self {
        Self::coded(failure.code(), failure.status(), failure.message())
    }
}

pub(crate) async fn revoke(
    State(state): State<AppState>,
    Path(name): Path<String>,
    workspace: crate::api_v1::extract::Workspace,
) -> crate::api_errors::ApiResult<StatusCode> {
    refresh_inventory(&state.client, true).await;
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let endpoint = crate::gateway::endpoint();
    let outcome = revoke_credential(
        &state.client,
        endpoint.as_ref(),
        &snapshot(),
        &config,
        &name,
    )
    .await?;
    nothing_stored_refusal(&outcome).map_or(Ok(StatusCode::NO_CONTENT), Err)
}

pub(crate) fn nothing_stored_refusal(
    outcome: &RevocationOutcome,
) -> Option<crate::api_errors::ApiError> {
    (outcome.credentials_revoked == 0).then(|| {
        crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::McpCredentialNotFound)
            .with_detail("serverName", Value::String(outcome.server_name.clone()))
    })
}

#[cfg(test)]
#[path = "mcp_revocation_tests.rs"]
mod tests;
