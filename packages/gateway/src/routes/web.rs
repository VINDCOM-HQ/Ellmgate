use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ellmgate_gateway_api::common::Data;
use serde::Deserialize;

use crate::admin::AdminClient;
use crate::agent_tools::{MANAGED_TOOL_SERVER, WEB_FETCH_TOOL, WEB_SEARCH_TOOL};
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ratelimit::RateLimiter;
use crate::routes::house_reply::data;
use crate::state::{ConsoleToGatewayToken, DeploymentTenant};
use crate::tool_approval::audit::AdminApprovalAudit;
use crate::tool_policy::{GatewayTool, GatewayToolKind, ToolEffect};
use crate::tool_policy_gate::{
    ContentFetchGuard, DirectCall, PolicyHops, authorise_direct_call, request_id,
};
use crate::web::client_events::{
    WEB_EVENTS_BUDGET_PER_MINUTE, WEB_EVENTS_OPERATION, WEB_EVENTS_TENANT_BUDGET_PER_MINUTE,
    WEB_EVENTS_TENANT_OPERATION, WEB_EVENTS_TENANT_PRINCIPAL, parse_client_events,
};
use crate::web::governance::{emit, subject};
use crate::web::request::{parse_fetch_request, parse_search_request};
use crate::web::{WebCaller, WebError};
use ellmgate_gateway_api::web::{WebClientEventsAccepted, WebFetchResponse, WebSearchResponse};

pub async fn post_search(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    body: Bytes,
) -> Result<Json<Data<WebSearchResponse>>, WebError> {
    let request = parse_search_request(&body)?;
    let arguments = serde_json::json!({ "query": request.query }).to_string();
    let authorised = authorise_web_call(&admin, &authed, WEB_SEARCH_TOOL, &arguments).await?;
    let caller = WebCaller {
        admin: &admin,
        rate_limiter: &rate_limiter,
        authed: &authed,
    };
    let audit = AdminApprovalAudit::new(admin.clone(), authed.clone(), request_id(), None);
    let audited = AtomicBool::new(false);
    let content = ContentFetchGuard::new(
        &authorised.policy,
        MANAGED_TOOL_SERVER,
        Some(&audit),
        &audited,
    );
    let response = crate::web::service()
        .search(&caller, request, &content)
        .await?;
    Ok(data(response))
}

pub async fn post_fetch(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    body: Bytes,
) -> Result<Json<Data<WebFetchResponse>>, WebError> {
    let request = parse_fetch_request(&body)?;
    let arguments = serde_json::json!({ "url": request.url.as_str() }).to_string();
    let authorised = authorise_web_call(&admin, &authed, WEB_FETCH_TOOL, &arguments).await?;
    let caller = WebCaller {
        admin: &admin,
        rate_limiter: &rate_limiter,
        authed: &authed,
    };
    let audit = AdminApprovalAudit::new(admin.clone(), authed.clone(), request_id(), None);
    let hops = PolicyHops::new(
        &authorised.policy,
        authorised.rule_key,
        MANAGED_TOOL_SERVER,
        Some(&audit),
    );
    let response = crate::web::service().fetch(&caller, request, &hops).await?;
    Ok(data(response))
}

async fn authorise_web_call(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    tool_name: &str,
    arguments: &str,
) -> Result<DirectCall, WebError> {
    let tool = GatewayTool {
        name: tool_name,
        kind: GatewayToolKind::of_managed(tool_name),
        effect: ToolEffect::Unknown,
    };
    authorise_direct_call(admin, authed, &tool, MANAGED_TOOL_SERVER, arguments)
        .await
        .map_err(WebError::from_gateway)
}

pub async fn post_events(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    body: Bytes,
) -> Result<(StatusCode, Json<Data<WebClientEventsAccepted>>), WebError> {
    rate_limiter
        .check_web_operation(
            authed.tenant(),
            &crate::routes::mcp::mcp_operation_principal(&authed),
            WEB_EVENTS_OPERATION,
            WEB_EVENTS_BUDGET_PER_MINUTE,
        )
        .await
        .map_err(WebError::from_gateway)?;
    let events = parse_client_events(&body)?;
    rate_limiter
        .check_web_units(
            authed.tenant(),
            WEB_EVENTS_TENANT_PRINCIPAL,
            WEB_EVENTS_TENANT_OPERATION,
            u32::try_from(events.len()).unwrap_or(u32::MAX),
            WEB_EVENTS_TENANT_BUDGET_PER_MINUTE,
        )
        .await
        .map_err(WebError::from_gateway)?;
    let user = subject(&authed);
    for reported in &events {
        emit(&admin, authed.tenant(), reported.to_event(&user));
    }
    Ok((
        StatusCode::ACCEPTED,
        data(WebClientEventsAccepted {
            accepted: events.len(),
        }),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebHealthQuery {}

pub async fn get_health(
    State(service_token): State<ConsoleToGatewayToken>,
    State(DeploymentTenant(tenant)): State<DeploymentTenant>,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    headers: HeaderMap,
    query: Result<Query<WebHealthQuery>, QueryRejection>,
) -> Response {
    if let Err(error) = crate::routes::admin::require_service_token(&headers, &service_token) {
        return error.into_response();
    }
    if query.is_err() {
        return GatewayError::BadRequest("the health route takes no query parameters".into())
            .into_response();
    }
    let service = crate::web::service();
    match crate::web::health::check(&service, admin.as_ref(), rate_limiter.redis(), tenant).await {
        Ok(report) => {
            let mut response = Json(crate::admin::DataEnvelope { data: report }).into_response();
            response.headers_mut().insert(
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("no-store"),
            );
            response
        }
        Err(error) => error.into_response(),
    }
}
