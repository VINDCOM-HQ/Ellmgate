pub mod admin;
pub mod chat;
pub mod client_events;
pub mod commands;
pub mod compat;
pub mod console_internal;
pub mod console_reply;
pub mod declarative_plugins;
pub mod embeddings;
pub(crate) mod embeddings_policy;
pub mod folders;
pub mod health;
pub mod house_reply;
pub mod idempotency;
pub mod integration_rotation;
pub mod mcp;
pub mod mcp_authorization_discovery;
pub mod mcp_connections;
pub mod mcp_oauth;
pub mod mcp_server_purge;
pub mod messages;
pub mod models;
pub mod observability_admin;
pub(crate) mod ollama_connection;
pub mod openai_compat;
pub mod personas;
pub mod responses;
pub mod sealed_content;
pub mod session_delete;
pub mod session_download;
pub mod session_memory_consent;
pub mod session_messages;
pub mod session_policy_hold;
pub mod session_update;
pub mod sessions;
pub mod shared;
pub mod skills;
pub mod sse_frame;
pub mod tool_approvals;
pub mod web;
pub mod wiki;

use std::net::SocketAddr;

use axum::Router;
use axum::extract::{ConnectInfo, Request, State};
use axum::middleware::Next;
use axum::response::Response;
use axum::routing::{delete, get, patch, post, put};

use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::state::AppState;

pub fn health_router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health::health))
        .route("/ready", get(health::ready))
}

pub fn metrics_router() -> Router<AppState> {
    Router::new().route("/metrics", get(health::metrics))
}

pub fn mcp_oauth_router() -> Router<AppState> {
    mcp_oauth::browser_router()
}

pub fn admin_router() -> Router<AppState> {
    console_internal::router()
}

pub fn openai_routes() -> Router<AppState> {
    Router::new()
        .route("/v1/models", get(models::list_models))
        .route("/v1/models/{*model}", get(models::get_model))
        .route("/v1/chat/completions", post(chat::post_chat_completions))
        .route("/v1/responses", post(responses::post_responses))
        .route("/v1/embeddings", post(embeddings::post_embeddings))
}

pub fn native_routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/providers", get(models::list_providers))
        .route("/api/v1/personas", get(personas::list_selectable))
        .route("/api/v1/wiki/sections", get(wiki::list))
        .route("/api/v1/wiki/retrieval", get(wiki::retrieve))
        .route("/api/v1/sealed-content/report", get(sealed_content::report))
        .route("/api/v1/sealed-content/purges", post(sealed_content::purge))
        .route(
            "/api/v1/sessions/{sessionId}/sealed-title",
            put(sealed_content::reseal_title),
        )
        .route(
            "/api/v1/sessions",
            get(sessions::list)
                .post(sessions::create)
                .delete(sessions::delete_all),
        )
        .route(
            "/api/v1/sessions/{sessionId}",
            get(sessions::get)
                .patch(sessions::update)
                .delete(sessions::delete_one),
        )
        .route(
            "/api/v1/sessions/{sessionId}/messages",
            get(sessions::list_messages),
        )
        .route(
            "/api/v1/sessions/{sessionId}/download",
            get(session_download::download),
        )
        .route(
            "/api/v1/sessions/{sessionId}/turns",
            post(chat::post_chat_native),
        )
        .route(
            "/api/v1/sessions/{sessionId}/policy-hold/acknowledgement",
            post(session_policy_hold::acknowledge),
        )
        .route(
            "/api/v1/sessions/{sessionId}/approvals/{approvalId}/decision",
            post(tool_approvals::decide_approval),
        )
        .route(
            "/api/v1/sessions/{sessionId}/memory-consent",
            put(session_memory_consent::set_memory_consent)
                .get(session_memory_consent::get_memory_consent),
        )
        .route("/api/v1/folders", get(folders::list).post(folders::create))
        .route(
            "/api/v1/folders/{folderId}",
            patch(folders::rename).delete(folders::delete_one),
        )
        .route(
            "/api/v1/sessions/{sessionId}/shares",
            post(shared::create_share)
                .get(shared::share_access)
                .patch(shared::update_share_access)
                .delete(shared::revoke_share),
        )
        .route("/api/v1/shares/{shareId}", get(shared::view_shared))
        .route(
            "/api/v1/shares/{shareId}/messages",
            get(shared::shared_messages),
        )
        .route("/api/v1/share-audience", get(shared::share_audience))
        .route("/api/v1/share-policy", get(shared::share_policy))
        .route(
            "/api/v1/sessions/{sessionId}/messages/{messageId}",
            delete(messages::delete_one),
        )
        .route(
            "/api/v1/sessions/{sessionId}/messages/{messageId}/attachments/{attachmentId}",
            get(sessions::get_attachment),
        )
        .route("/api/v1/skills", get(skills::list_skills))
        .route("/api/v1/commands", get(commands::list_commands))
        .route("/api/v1/web-searches", post(web::post_search))
        .route("/api/v1/web-fetches", post(web::post_fetch))
        .route("/api/v1/web-access-events", post(web::post_events))
        .route(
            "/api/v1/client-events",
            post(client_events::post_events).layer(axum::extract::DefaultBodyLimit::max(
                ellmgate_gateway_api::client_events::MAX_CLIENT_EVENTS_BODY_BYTES,
            )),
        )
        .route("/api/v1/mcp-inventory", get(mcp::get_inventory))
        .route(
            "/api/v1/mcp-servers/{serverName}/tool-calls",
            post(mcp::post_call),
        )
        .route(
            "/api/v1/mcp-credentials",
            get(mcp_connections::list_connections),
        )
        .route(
            "/api/v1/mcp-servers/{serverId}/credential",
            delete(mcp_connections::disconnect),
        )
        .route(
            "/api/v1/declarative-plugins",
            get(declarative_plugins::list_declarative_plugins),
        )
        .route(
            "/api/v1/declarative-plugins/{pluginName}/calls",
            post(declarative_plugins::execute_declarative_tool),
        )
        .route(
            "/api/v1/integration-access-keys/current/rotation-status",
            get(integration_rotation::rotation_due),
        )
        .route(
            "/api/v1/integration-access-keys/current/rotations",
            post(integration_rotation::rotate),
        )
        .route(
            "/api/v1/sessions/{sessionId}/messages/{messageId}/retries",
            post(chat::post_retry),
        )
        .route(
            "/api/v1/sessions/{sessionId}/messages/{messageId}/edits",
            post(chat::post_edit),
        )
        .route(
            "/api/v1/sessions/{sessionId}/summaries",
            post(sessions::summarize),
        )
        .merge(mcp_oauth::native_routes())
}

pub fn gated_router() -> Router<AppState> {
    let router = openai_routes().merge(native_routes());
    let router = match crate::extensions::current().bot {
        Some(bot) => router.merge(bot.routes()),
        None => router,
    };
    router.fallback(openai_compat::route_fallback)
}

pub async fn enforce_enterprise(
    State(deps): State<crate::state::GateDeps>,
    authed: AuthContext,
    request: Request,
    next: Next,
) -> Response {
    let family = gateway_core::error_family::ErrorFamily::of_path(request.uri().path());
    match enforce_enterprise_inner(deps, authed, request, next).await {
        Ok(response) => response,
        Err(error) => error.into_response_for(family),
    }
}

async fn enforce_enterprise_inner(
    deps: crate::state::GateDeps,
    authed: AuthContext,
    mut request: Request,
    next: Next,
) -> Result<Response> {
    let crate::state::GateDeps {
        admin,
        verifier,
        device,
        db,
        rate_limiter,
        trusted_proxies,
        admin_cache_ttl,
    } = deps;
    enforce_bot_scope(&authed, &request)?;
    rate_limiter
        .check_request(authed.tenant(), authed.user())
        .await?;
    if let Some(key_id) = authed.integration_key_id() {
        let rpm = authed.integration_rate_limit_rpm().unwrap_or(120);
        rate_limiter.check_integration_key(key_id, rpm).await?;
    }
    chat::enforce_active_cached(&admin, &rate_limiter, &authed, admin_cache_ttl.0).await?;
    chat::enforce_license_cached(&admin, &rate_limiter, &authed, admin_cache_ttl.0).await?;
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0);
    if authed.is_integration() {
        let ip = chat::client_ip(request.headers(), peer, &trusted_proxies);
        crate::ip_allowlist::enforce_ip_allowlist(ip, authed.integration_ip_allowlist())?;
    }
    let facts = crate::request_facts::RequestFacts::from_listener(
        request.uri(),
        request.headers(),
        peer,
        &trusted_proxies.0,
        request
            .extensions()
            .get::<crate::inbound_tls::DirectTls>()
            .is_some(),
    );
    if !authed.is_integration() && !authed.is_console_assertion() {
        crate::device_proof::enforce(
            &db,
            rate_limiter.redis(),
            &authed,
            &crate::device_proof::DeviceProofRequest {
                method: request.method(),
                htu: &facts.htu,
                headers: request.headers(),
                access_token: facts.access_token,
            },
        )
        .await?;
    }
    let standing = crate::device_assertion::enforce(
        &device,
        &verifier.device_policy(),
        &authed,
        crate::device_assertion::DeviceRequest {
            issuer: verifier.issuer_kind(authed.issuer()),
            method: request.method(),
            uri: request.uri(),
            headers: request.headers(),
            facts: &facts,
        },
    )
    .await?;
    let authed = crate::client_claim::settle(authed, standing);
    request.extensions_mut().insert(authed);
    Ok(next.run(request).await)
}

fn enforce_bot_scope(authed: &AuthContext, request: &Request) -> Result<()> {
    enforce_bot_scope_with(crate::extensions::current().bot, authed, request)
}

fn enforce_bot_scope_with(
    bot: Option<&dyn crate::extensions::BotDelegation>,
    authed: &AuthContext,
    request: &Request,
) -> Result<()> {
    if !authed.claims_delegation() {
        return Ok(());
    }
    let route = request
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(axum::extract::MatchedPath::as_str);
    let admitted = match (bot, authed.delegation(), route) {
        (Some(bot), Some(delegation), Some(route)) => {
            bot.admits_route(request.method(), route, delegation)
        }
        _ => false,
    };
    if admitted {
        return Ok(());
    }
    tracing::warn!(
        event = "bot_delegation",
        outcome = "out_of_scope",
        "a delegated bot request was outside the bot route scope"
    );
    Err(GatewayError::Forbidden(
        gateway_core::error::ForbiddenReason::BotScope,
    ))
}

#[cfg(test)]
#[path = "bot_scope_gate_tests.rs"]
mod bot_scope_gate_tests;

#[cfg(test)]
#[path = "bot_session_scope_db_tests.rs"]
mod bot_session_scope_db_tests;

#[cfg(test)]
mod mcp_listing_surface_tests {
    #[test]
    fn the_native_surface_registers_no_tenant_registry_mcp_listing() {
        let source = include_str!("mod.rs");
        let routing = source
            .split("pub fn native_routes()")
            .nth(1)
            .and_then(|rest| rest.split("#[cfg(test)]").next())
            .expect("native_routes body");
        assert!(
            !routing.contains("\"/api/v1/mcp-servers\""),
            "the tenant registry listing carries no per-user state and has no caller"
        );
        assert!(
            routing.contains("/api/v1/mcp-inventory"),
            "the per-user MCP inventory is the listing surface and must stay registered"
        );
    }
}

#[cfg(test)]
#[path = "native_route_catalogue_tests.rs"]
mod native_route_catalogue_tests;
