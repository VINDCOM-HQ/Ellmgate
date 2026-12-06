use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::errors::ErrorResponse;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::routes::admin::require_service_token;
use crate::routes::mcp_oauth::McpOauthBroker;
use crate::routes::mcp_oauth::discovery::{
    AuthorizationDiscovery, DiscoveryRefusal, MetadataSource, discover,
};
use crate::state::ConsoleToGatewayToken;

const MAX_URL_LEN: usize = 2048;
const MAX_LISTED: usize = 128;
const ID_JAG_GRANT_PROFILE: &str = "urn:ietf:params:oauth:grant-profile:id-jag";

pub const CODE_TARGET_REFUSED: &str = "mcp_discovery_target_refused";
pub const CODE_PROTECTED_RESOURCE_UNAVAILABLE: &str = "mcp_protected_resource_metadata_unavailable";
pub const CODE_PROTECTED_RESOURCE_MISMATCH: &str = "mcp_protected_resource_mismatch";
pub const CODE_AUTHORIZATION_SERVER_UNAVAILABLE: &str =
    "mcp_authorization_server_metadata_unavailable";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiscoveryRequestBody {
    pub mcp_server_url: String,
    #[serde(default)]
    pub resource_metadata_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedResourcePayload {
    pub resource: String,
    pub authorization_servers: Vec<String>,
    pub scopes_supported: Vec<String>,
    pub metadata_url: String,
    pub pointer_rejected: bool,
    pub document: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizationServerPayload {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub revocation_endpoint: Option<String>,
    pub registration_endpoint: Option<String>,
    pub service_documentation: Option<String>,
    pub jwks_uri: Option<String>,
    pub scopes_supported: Vec<String>,
    pub code_challenge_methods_supported: Vec<String>,
    pub issuer_parameter_supported: bool,
    pub cimd_supported: bool,
    pub id_jag_profile_supported: bool,
    pub metadata_source: MetadataSource,
    pub metadata_url: String,
    pub document: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryPayload {
    pub protected_resource: ProtectedResourcePayload,
    pub authorization_server: AuthorizationServerPayload,
}

fn bounded_list(values: Vec<String>) -> Vec<String> {
    values
        .into_iter()
        .filter(|value| value.len() <= MAX_URL_LEN)
        .take(MAX_LISTED)
        .collect()
}

fn bounded_optional(value: Option<String>) -> Option<String> {
    value.filter(|value| value.len() <= MAX_URL_LEN)
}

impl From<AuthorizationDiscovery> for DiscoveryPayload {
    fn from(found: AuthorizationDiscovery) -> Self {
        let prm = found.protected_resource;
        let server = found.authorization_server;
        let metadata = server.metadata;
        let id_jag_profile_supported = metadata
            .authorization_grant_profiles_supported
            .iter()
            .any(|profile| profile == ID_JAG_GRANT_PROFILE);
        Self {
            protected_resource: ProtectedResourcePayload {
                resource: prm.metadata.resource,
                authorization_servers: bounded_list(prm.metadata.authorization_servers),
                scopes_supported: bounded_list(prm.metadata.scopes_supported),
                metadata_url: prm.metadata_url,
                pointer_rejected: found.pointer_rejected,
                document: prm.document,
            },
            authorization_server: AuthorizationServerPayload {
                issuer: found.issuer,
                authorization_endpoint: metadata.authorization_endpoint,
                token_endpoint: metadata.token_endpoint,
                revocation_endpoint: metadata.revocation_endpoint,
                registration_endpoint: metadata.registration_endpoint,
                service_documentation: bounded_optional(metadata.service_documentation),
                jwks_uri: bounded_optional(metadata.jwks_uri),
                scopes_supported: bounded_list(metadata.scopes_supported),
                code_challenge_methods_supported: bounded_list(
                    metadata.code_challenge_methods_supported,
                ),
                issuer_parameter_supported: metadata.issuer_parameter_supported,
                cimd_supported: metadata.cimd_supported,
                id_jag_profile_supported,
                metadata_source: server.source,
                metadata_url: server.metadata_url,
                document: server.document,
            },
        }
    }
}

fn bounded_url(raw: &str, param: &str) -> Result<String> {
    let trimmed = raw.trim();
    let usable = !trimmed.is_empty()
        && trimmed.len() <= MAX_URL_LEN
        && url::Url::parse(trimmed).is_ok_and(|parsed| parsed.has_host());
    if usable {
        Ok(trimmed.to_string())
    } else {
        Err(GatewayError::BadRequest(BadRequestInfo::with_param(
            "url is missing or malformed",
            param,
        )))
    }
}

#[must_use]
pub const fn refusal_answer(refusal: DiscoveryRefusal) -> (&'static str, &'static str) {
    match refusal {
        DiscoveryRefusal::ServerEgressRefused
        | DiscoveryRefusal::IssuerEgressRefused
        | DiscoveryRefusal::EndpointEgressRefused => (
            CODE_TARGET_REFUSED,
            "The MCP server or its authorisation server is not a permitted egress target",
        ),
        DiscoveryRefusal::ProtectedResourceUnavailable => (
            CODE_PROTECTED_RESOURCE_UNAVAILABLE,
            "The MCP server publishes no protected resource metadata",
        ),
        DiscoveryRefusal::ResourceOriginMismatch => (
            CODE_PROTECTED_RESOURCE_MISMATCH,
            "The protected resource metadata names a different origin than the MCP server",
        ),
        DiscoveryRefusal::ServerUrlInvalid
        | DiscoveryRefusal::IssuerInvalid
        | DiscoveryRefusal::AuthorizationServerNotAdvertised
        | DiscoveryRefusal::AuthorizationServerNotConfigured
        | DiscoveryRefusal::MetadataUnavailable
        | DiscoveryRefusal::IssuerMismatch
        | DiscoveryRefusal::PkceUnsupported => (
            CODE_AUTHORIZATION_SERVER_UNAVAILABLE,
            "No usable authorisation server metadata was found for this MCP server",
        ),
    }
}

fn refusal_response(refusal: DiscoveryRefusal) -> Response {
    let (code, message) = refusal_answer(refusal);
    gateway_core::error_house::house_response(&ErrorResponse::new(
        code,
        message,
        StatusCode::UNPROCESSABLE_ENTITY.as_u16(),
    ))
}

pub async fn discovery_response(
    broker: &McpOauthBroker,
    body: DiscoveryRequestBody,
) -> Result<Response> {
    let mcp_server_url = bounded_url(&body.mcp_server_url, "mcpServerUrl")?;
    let resource_metadata_url = body
        .resource_metadata_url
        .as_deref()
        .map(|raw| bounded_url(raw, "resourceMetadataUrl"))
        .transpose()?;
    let outcome = discover(
        &broker.http,
        &broker.egress,
        &mcp_server_url,
        resource_metadata_url.as_deref(),
    )
    .await;
    Ok(match outcome {
        Ok(found) => Json(crate::admin::DataEnvelope {
            data: DiscoveryPayload::from(found),
        })
        .into_response(),
        Err(refusal) => refusal_response(refusal),
    })
}

pub async fn create_discovery(
    State(service_token): State<ConsoleToGatewayToken>,
    State(broker): State<Arc<McpOauthBroker>>,
    headers: HeaderMap,
    body: std::result::Result<Json<DiscoveryRequestBody>, JsonRejection>,
) -> Result<Response> {
    require_service_token(&headers, &service_token)?;
    match body {
        Ok(Json(body)) => discovery_response(broker.as_ref(), body).await,
        Err(rejection) => Ok(rejection.into_response()),
    }
}

#[cfg(test)]
#[path = "mcp_authorization_discovery_tests.rs"]
mod tests;
