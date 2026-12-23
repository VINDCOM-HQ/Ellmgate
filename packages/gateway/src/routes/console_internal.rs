use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{get, post};

use super::{
    mcp_authorization_discovery, mcp_server_purge, observability_admin, ollama_connection, web,
};
use crate::state::AppState;

pub const SESSION_MESSAGES_PATH: &str =
    "/internal/v1/console/users/{userId}/sessions/{sessionId}/messages";
pub const MCP_CREDENTIAL_PURGES_PATH: &str =
    "/internal/v1/console/mcp-servers/{mcpServerId}/credential-purges";
pub const WEB_SEARCH_HEALTH_PATH: &str = "/internal/v1/console/web-search/health";
pub const MCP_AUTHORIZATION_DISCOVERIES_PATH: &str =
    "/internal/v1/console/mcp-authorization-discoveries";

pub const OLLAMA_CONNECTION_CHECK_PATH: &str = "/internal/v1/console/ollama/connection-check";

pub const ROUTES: &[(&str, &str)] = &[
    ("GET", SESSION_MESSAGES_PATH),
    ("POST", MCP_CREDENTIAL_PURGES_PATH),
    ("GET", WEB_SEARCH_HEALTH_PATH),
    ("POST", OLLAMA_CONNECTION_CHECK_PATH),
    ("POST", MCP_AUTHORIZATION_DISCOVERIES_PATH),
];

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            SESSION_MESSAGES_PATH,
            get(observability_admin::session_messages),
        )
        .route(
            MCP_CREDENTIAL_PURGES_PATH,
            post(mcp_server_purge::purge_server_credentials),
        )
        .route(WEB_SEARCH_HEALTH_PATH, get(web::get_health))
        .route(
            OLLAMA_CONNECTION_CHECK_PATH,
            post(ollama_connection::check).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            MCP_AUTHORIZATION_DISCOVERIES_PATH,
            post(mcp_authorization_discovery::create_discovery),
        )
}

#[cfg(test)]
#[path = "console_internal_tests.rs"]
mod tests;
