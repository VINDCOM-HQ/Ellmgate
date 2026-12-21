use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;

use crate::AppState;
use crate::mcp_client::{
    CODE_AUTH_REQUIRED, CODE_POLICY_STALE, ERROR_CODE_HEADER, Inventory, refresh_inventory,
    snapshot,
};

const AUTHORIZATION_TIMEOUT_MS: u64 = 30_000;
const MAX_LAUNCH_URL_BYTES: usize = 2048;

const CODE_SERVER_UNKNOWN: &str = "mcp_server_unknown";
const CODE_SERVER_NOT_PENDING: &str = "mcp_server_not_pending";
const CODE_GATEWAY_UNREACHABLE: &str = "mcp_gateway_unreachable";
const CODE_GATEWAY_UNAUTHENTICATED: &str = "mcp_gateway_unauthenticated";
const CODE_UNCONFIGURED: &str = "mcp_authorization_unconfigured";
const CODE_DENIED: &str = "mcp_authorization_denied";
const CODE_RATE_LIMITED: &str = "mcp_authorization_rate_limited";
const CODE_PROVIDER_UNAVAILABLE: &str = "mcp_authorization_provider_unavailable";
const CODE_GATEWAY_BUSY: &str = "mcp_authorization_unavailable";
const CODE_REJECTED: &str = "mcp_authorization_rejected";
const CODE_UNUSABLE: &str = "mcp_authorization_unusable";
const CODE_EXPIRED: &str = "mcp_authorization_expired";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthorizationFailure {
    PolicyStale,
    UnknownServer,
    NotPending,
    GatewayUnreachable,
    GatewayUnauthenticated,
    NotConfigured,
    Denied,
    RateLimited,
    ProviderUnavailable,
    GatewayBusy,
    Rejected,
    Unusable,
    Expired,
}

impl AuthorizationFailure {
    pub const fn status(self) -> StatusCode {
        match self {
            Self::PolicyStale | Self::GatewayUnreachable | Self::GatewayBusy => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            Self::UnknownServer | Self::NotConfigured => StatusCode::NOT_FOUND,
            Self::NotPending => StatusCode::CONFLICT,
            Self::GatewayUnauthenticated => StatusCode::UNAUTHORIZED,
            Self::Denied => StatusCode::FORBIDDEN,
            Self::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            Self::ProviderUnavailable | Self::Rejected | Self::Unusable | Self::Expired => {
                StatusCode::BAD_GATEWAY
            }
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::PolicyStale => CODE_POLICY_STALE,
            Self::UnknownServer => CODE_SERVER_UNKNOWN,
            Self::NotPending => CODE_SERVER_NOT_PENDING,
            Self::GatewayUnreachable => CODE_GATEWAY_UNREACHABLE,
            Self::GatewayUnauthenticated => CODE_GATEWAY_UNAUTHENTICATED,
            Self::NotConfigured => CODE_UNCONFIGURED,
            Self::Denied => CODE_DENIED,
            Self::RateLimited => CODE_RATE_LIMITED,
            Self::ProviderUnavailable => CODE_PROVIDER_UNAVAILABLE,
            Self::GatewayBusy => CODE_GATEWAY_BUSY,
            Self::Rejected => CODE_REJECTED,
            Self::Unusable => CODE_UNUSABLE,
            Self::Expired => CODE_EXPIRED,
        }
    }

    pub const fn message(self) -> &'static str {
        match self {
            Self::PolicyStale => {
                "The MCP policy could not be refreshed, so authorisation cannot be started. Try again shortly."
            }
            Self::UnknownServer => "No MCP server by that name is available to you.",
            Self::NotPending => "This MCP server does not need authorisation.",
            Self::GatewayUnreachable => {
                "The gateway could not be reached to start authorisation. Check your connection and try again."
            }
            Self::GatewayUnauthenticated => {
                "Your gateway session is no longer valid. Sign in again, then start authorisation."
            }
            Self::NotConfigured => {
                "This MCP server is not configured for per-user sign-in. Ask your administrator to configure it."
            }
            Self::Denied => "You are not permitted to authorise this MCP server.",
            Self::RateLimited => "Too many authorisation attempts. Wait a minute, then try again.",
            Self::ProviderUnavailable => {
                "The service could not be reached to start sign-in. Try again shortly."
            }
            Self::GatewayBusy => "Authorisation cannot be started right now. Try again shortly.",
            Self::Rejected => "The gateway did not accept this authorisation request.",
            Self::Unusable => "The gateway did not return a usable sign-in link.",
            Self::Expired => "The sign-in link had already expired when it was issued. Try again.",
        }
    }
}

impl std::fmt::Display for AuthorizationFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.message())
    }
}

impl std::error::Error for AuthorizationFailure {}

#[derive(Clone, PartialEq, Eq)]
pub struct LaunchGrant {
    pub flow_id: String,
    pub server_name: String,
    pub launch_url: String,
    pub expires_at: String,
}

impl std::fmt::Debug for LaunchGrant {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LaunchGrant")
            .field("flow_id", &self.flow_id)
            .field("server_name", &self.server_name)
            .field("launch_url", &"redacted")
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

pub(crate) fn authorizations_url(base_url: &str, server_name: &str) -> String {
    format!(
        "{base_url}/api/v1/mcp-servers/{}/authorizations",
        crate::mcp_revocation::encode_path_segment(server_name)
    )
}

fn openable_launch_url(raw: &str, gateway_base_url: &str) -> Option<String> {
    let candidate = raw.trim();
    if candidate.is_empty() || candidate.len() > MAX_LAUNCH_URL_BYTES {
        return None;
    }
    let launch = crate::gateway_device::allowed_transport_url(candidate)?;
    match launch.scheme() {
        "https" => Some(candidate.to_string()),
        "http"
            if crate::gateway_device::allowed_transport_url(gateway_base_url)
                .is_some_and(|gateway| gateway.origin() == launch.origin()) =>
        {
            Some(candidate.to_string())
        }
        _ => None,
    }
}

fn refusal_from_response(status: StatusCode, error_code: Option<&str>) -> AuthorizationFailure {
    if error_code == Some(CODE_AUTH_REQUIRED) {
        return AuthorizationFailure::Rejected;
    }
    match status {
        StatusCode::UNAUTHORIZED => AuthorizationFailure::GatewayUnauthenticated,
        StatusCode::NOT_FOUND => AuthorizationFailure::NotConfigured,
        StatusCode::FORBIDDEN => AuthorizationFailure::Denied,
        StatusCode::TOO_MANY_REQUESTS => AuthorizationFailure::RateLimited,
        StatusCode::BAD_GATEWAY => AuthorizationFailure::ProviderUnavailable,
        StatusCode::SERVICE_UNAVAILABLE => AuthorizationFailure::GatewayBusy,
        _ => AuthorizationFailure::Rejected,
    }
}

async fn mint_launch(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    inventory: &Inventory,
    server_name: &str,
) -> Result<LaunchGrant, AuthorizationFailure> {
    if inventory.freshness().is_err() {
        return Err(AuthorizationFailure::PolicyStale);
    }
    let requested = server_name.trim();
    let Some(pending) = inventory.pending_for(requested) else {
        return Err(if inventory.knows_server(requested) {
            AuthorizationFailure::NotPending
        } else {
            AuthorizationFailure::UnknownServer
        });
    };
    let server = pending.server_name.clone();
    let Some(endpoint) = endpoint else {
        return Err(AuthorizationFailure::GatewayUnreachable);
    };

    let url = authorizations_url(&endpoint.base_url, &server);
    let request =
        crate::gateway_device::request(client, reqwest::Method::POST, &url, &endpoint.token)
            .map_err(|_| AuthorizationFailure::GatewayUnreachable)?;
    let Ok(response) = request
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_millis(AUTHORIZATION_TIMEOUT_MS))
        .send()
        .await
    else {
        return Err(AuthorizationFailure::GatewayUnreachable);
    };

    let status = response.status();
    let error_code = response
        .headers()
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if !status.is_success() {
        crate::gateway_device::observe(status.as_u16(), response.headers());
        return Err(refusal_from_response(status, error_code.as_deref()));
    }
    let Ok(bytes) = response.bytes().await else {
        return Err(AuthorizationFailure::GatewayUnreachable);
    };
    let Ok(ellmgate_gateway_api::common::Data { data: wire }) = serde_json::from_slice::<
        ellmgate_gateway_api::common::Data<ellmgate_gateway_api::mcp::BeginAuthorizationResult>,
    >(&bytes) else {
        return Err(AuthorizationFailure::Unusable);
    };
    if wire.server != server {
        return Err(AuthorizationFailure::Unusable);
    }
    let launch_url = openable_launch_url(&wire.launch_url, &endpoint.base_url)
        .ok_or(AuthorizationFailure::Unusable)?;
    let expires_at_ms = u64::try_from(wire.expires_at.timestamp_millis())
        .map_err(|_| AuthorizationFailure::Unusable)?;
    if expires_at_ms <= crate::clock::now_ms() {
        return Err(AuthorizationFailure::Expired);
    }
    Ok(LaunchGrant {
        flow_id: wire.authorization_id.to_string(),
        server_name: server,
        launch_url,
        expires_at: crate::clock::iso8601_millis(expires_at_ms),
    })
}

pub async fn begin_authorization(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    inventory: &Inventory,
    server_name: &str,
) -> Result<LaunchGrant, AuthorizationFailure> {
    let outcome = mint_launch(client, endpoint, inventory, server_name).await;
    match &outcome {
        Ok(grant) => tracing::info!(
            server = %grant.server_name,
            "mcp authorisation launch issued"
        ),
        Err(failure) => tracing::warn!(
            code = failure.code(),
            "mcp authorisation could not be started"
        ),
    }
    outcome
}

impl From<AuthorizationFailure> for crate::api_errors::ApiError {
    fn from(failure: AuthorizationFailure) -> Self {
        Self::coded(failure.code(), failure.status(), failure.message())
    }
}

pub async fn authorize(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> crate::api_errors::ApiResult<axum::response::Response> {
    refresh_inventory(&state.client, true).await;
    let endpoint = crate::gateway::endpoint();
    let grant = begin_authorization(&state.client, endpoint.as_ref(), &snapshot(), &name).await?;
    let started = ellmgate_engine_api::mcp::McpAuthorizationStarted {
        flow_id: grant.flow_id,
        expires_at: ellmgate_engine_api::Timestamp::from_millis(
            crate::clock::parse_iso8601_millis(&grant.expires_at).unwrap_or(0),
        ),
        server_name: grant.server_name,
        launch_url: grant.launch_url,
    };
    let (server, flow) = (started.server_name.clone(), started.flow_id.clone());
    Ok(crate::api_v1::body::created(
        &[
            "mcp-servers",
            server.as_str(),
            "authorizations",
            flow.as_str(),
        ],
        started,
    ))
}

pub(crate) fn authorization_url(base_url: &str, server_name: &str, flow_id: &str) -> String {
    format!(
        "{}/{}",
        authorizations_url(base_url, server_name),
        crate::mcp_revocation::encode_path_segment(flow_id)
    )
}

fn engine_state(
    status: ellmgate_gateway_api::mcp::AuthorizationStatus,
) -> ellmgate_engine_api::mcp::McpAuthorizationState {
    use ellmgate_engine_api::mcp::McpAuthorizationState as State;
    use ellmgate_gateway_api::mcp::AuthorizationStatus as Gateway;
    match status {
        Gateway::Initiated => State::Initiated,
        Gateway::Launched => State::Launched,
        Gateway::Completed => State::Completed,
        Gateway::Failed => State::Failed,
    }
}

pub async fn fetch_authorization_status(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    server_name: &str,
    flow_id: uuid::Uuid,
) -> crate::api_errors::ApiResult<ellmgate_engine_api::mcp::McpAuthorizationStatus> {
    let Some(endpoint) = endpoint else {
        return Err(AuthorizationFailure::GatewayUnreachable.into());
    };
    let url = authorization_url(&endpoint.base_url, server_name, &flow_id.to_string());
    let request =
        crate::gateway_device::request(client, reqwest::Method::GET, &url, &endpoint.token)
            .map_err(|_| AuthorizationFailure::GatewayUnreachable)?;
    let Ok(response) = request
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_millis(AUTHORIZATION_TIMEOUT_MS))
        .send()
        .await
    else {
        return Err(AuthorizationFailure::GatewayUnreachable.into());
    };
    let status = response.status();
    if status == StatusCode::NOT_FOUND {
        return Err(crate::api_errors::ApiError::new(
            crate::api_errors::ErrorCode::McpAuthorizationNotFound,
        ));
    }
    if !status.is_success() {
        crate::gateway_device::observe(status.as_u16(), response.headers());
        let error_code = response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        return Err(refusal_from_response(status, error_code.as_deref()).into());
    }
    let Ok(bytes) = response.bytes().await else {
        return Err(AuthorizationFailure::GatewayUnreachable.into());
    };
    let Ok(ellmgate_gateway_api::common::Data { data: wire }) = serde_json::from_slice::<
        ellmgate_gateway_api::common::Data<ellmgate_gateway_api::mcp::AuthorizationStatusPayload>,
    >(&bytes) else {
        return Err(AuthorizationFailure::Unusable.into());
    };
    if wire.authorization_id != flow_id {
        return Err(AuthorizationFailure::Unusable.into());
    }
    Ok(ellmgate_engine_api::mcp::McpAuthorizationStatus {
        flow_id: flow_id.to_string(),
        server_name: server_name.to_string(),
        status: engine_state(wire.status),
    })
}

pub async fn authorization_status(
    State(state): State<AppState>,
    Path((name, flow_id)): Path<(String, String)>,
) -> crate::api_errors::ApiResult<axum::response::Response> {
    let Ok(flow_id) = uuid::Uuid::parse_str(&flow_id) else {
        return Err(crate::api_errors::ApiError::invalid_request(
            "flowId",
            "Must be an authorisation flow id",
        ));
    };
    let endpoint = crate::gateway::endpoint();
    let status =
        fetch_authorization_status(&state.client, endpoint.as_ref(), &name, flow_id).await?;
    Ok(crate::api_v1::body::data_body(status).into_response())
}

#[cfg(test)]
#[path = "mcp_authorization_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mcp_authorization_status_tests.rs"]
mod status_tests;
