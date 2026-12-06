use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tracing::warn;
use url::Url;

use crate::http_body_limit::{CappedBodyError, read_body_capped};
use crate::mcp::MCP_PROTOCOL_VERSION;
use crate::mcp_protocol::HEADER_PROTOCOL_VERSION;

use super::egress::EgressGuard;

const MAX_METADATA_BYTES: usize = 256 * 1024;
const PKCE_S256: &str = "S256";
pub const MAX_ENDPOINT_LEN: usize = 2048;
pub const PROTECTED_RESOURCE_PATH: &str = "/.well-known/oauth-protected-resource";
pub const AUTHORIZATION_SERVER_PATH: &str = "/.well-known/oauth-authorization-server";
pub const OPENID_CONFIGURATION_PATH: &str = "/.well-known/openid-configuration";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum DiscoveryRefusal {
    #[error("the configured mcp server url is not usable")]
    ServerUrlInvalid,
    #[error("the configured issuer is not usable")]
    IssuerInvalid,
    #[error("the mcp server url is not a permitted egress target")]
    ServerEgressRefused,
    #[error("the issuer is not a permitted egress target")]
    IssuerEgressRefused,
    #[error("the mcp server publishes no protected-resource metadata")]
    ProtectedResourceUnavailable,
    #[error("the protected-resource document names a different origin than the configured server")]
    ResourceOriginMismatch,
    #[error("the protected-resource document names no authorisation server")]
    AuthorizationServerNotAdvertised,
    #[error("the protected-resource document names no configured authorisation server")]
    AuthorizationServerNotConfigured,
    #[error("no authorisation-server metadata could be read for the configured issuer")]
    MetadataUnavailable,
    #[error("the authorisation-server metadata asserts a different issuer")]
    IssuerMismatch,
    #[error("the authorisation server advertises no supported proof-key method")]
    PkceUnsupported,
    #[error("an advertised endpoint is not a permitted egress target")]
    EndpointEgressRefused,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProtectedResourceMetadata {
    pub resource: String,
    #[serde(default)]
    pub authorization_servers: Vec<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthorizationServerMetadata {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub registration_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub jwks_uri: Option<String>,
    #[serde(default)]
    pub service_documentation: Option<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub authorization_grant_profiles_supported: Vec<String>,
    #[serde(default, rename = "authorization_response_iss_parameter_supported")]
    pub issuer_parameter_supported: bool,
    #[serde(default, rename = "client_id_metadata_document_supported")]
    pub cimd_supported: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MetadataSource {
    OauthAuthorizationServer,
    OpenidConfiguration,
    OpenidConfigurationAppended,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MetadataCandidate {
    pub url: String,
    pub source: MetadataSource,
}

#[derive(Debug, Clone)]
pub struct DiscoveredProtectedResource {
    pub metadata: ProtectedResourceMetadata,
    pub document: Value,
    pub metadata_url: String,
}

#[derive(Debug, Clone)]
pub struct DiscoveredAuthorizationServer {
    pub metadata: AuthorizationServerMetadata,
    pub document: Value,
    pub metadata_url: String,
    pub source: MetadataSource,
}

#[derive(Debug, Clone)]
pub struct ResolvedAuthorizationServer {
    pub metadata: AuthorizationServerMetadata,
    pub resource: String,
    pub scopes_supported: Vec<String>,
    pub protected_resource_metadata_present: bool,
}

#[derive(Debug, Clone)]
pub struct AuthorizationDiscovery {
    pub protected_resource: DiscoveredProtectedResource,
    pub pointer_rejected: bool,
    pub issuer: String,
    pub authorization_server: DiscoveredAuthorizationServer,
}

#[must_use]
pub fn canonical_identifier(raw: &str) -> Option<String> {
    crate::mcp_resource::canonical_mcp_resource_identifier(raw)
}

#[must_use]
fn origin_of(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    let origin = parsed.origin().ascii_serialization();
    (origin != "null").then_some(origin)
}

fn trimmed_path(url: &Url) -> &str {
    url.path().trim_end_matches('/')
}

#[must_use]
pub fn protected_resource_candidates(server: &Url) -> Vec<String> {
    let origin = server.origin().ascii_serialization();
    let path = trimmed_path(server);
    let root = format!("{origin}{PROTECTED_RESOURCE_PATH}");
    if path.is_empty() {
        vec![root]
    } else {
        vec![format!("{origin}{PROTECTED_RESOURCE_PATH}{path}"), root]
    }
}

#[must_use]
pub fn authorization_server_candidates(issuer: &Url) -> Vec<MetadataCandidate> {
    let origin = issuer.origin().ascii_serialization();
    let path = trimmed_path(issuer);
    let inserted = |well_known: &str, source| MetadataCandidate {
        url: format!("{origin}{well_known}{path}"),
        source,
    };
    let mut candidates = vec![
        inserted(
            AUTHORIZATION_SERVER_PATH,
            MetadataSource::OauthAuthorizationServer,
        ),
        inserted(
            OPENID_CONFIGURATION_PATH,
            MetadataSource::OpenidConfiguration,
        ),
    ];
    if !path.is_empty() {
        candidates.push(MetadataCandidate {
            url: format!("{origin}{path}{OPENID_CONFIGURATION_PATH}"),
            source: MetadataSource::OpenidConfigurationAppended,
        });
    }
    candidates
}

fn same_origin_pointer(server: &Url, pointer: Option<&str>) -> (Option<String>, bool) {
    let Some(raw) = pointer.map(str::trim).filter(|raw| !raw.is_empty()) else {
        return (None, false);
    };
    match Url::parse(raw) {
        Ok(parsed) if parsed.origin() == server.origin() => (Some(parsed.to_string()), false),
        _ => (None, true),
    }
}

async fn fetch_protected_resource(
    http: &reqwest::Client,
    egress: &EgressGuard,
    server: &Url,
    pointer: Option<&str>,
) -> (Option<DiscoveredProtectedResource>, bool) {
    let (pointer, pointer_rejected) = same_origin_pointer(server, pointer);
    let candidates = pointer
        .into_iter()
        .chain(protected_resource_candidates(server));
    for candidate in candidates {
        let Some(document) = fetch_document(http, egress, &candidate).await else {
            continue;
        };
        let Ok(metadata) = serde_json::from_value::<ProtectedResourceMetadata>(document.clone())
        else {
            continue;
        };
        return (
            Some(DiscoveredProtectedResource {
                metadata,
                document,
                metadata_url: candidate,
            }),
            pointer_rejected,
        );
    }
    (None, pointer_rejected)
}

fn checked_resource(
    document: &ProtectedResourceMetadata,
    server_origin: &str,
) -> Result<String, DiscoveryRefusal> {
    let advertised =
        canonical_identifier(&document.resource).ok_or(DiscoveryRefusal::ResourceOriginMismatch)?;
    let advertised_origin =
        origin_of(&document.resource).ok_or(DiscoveryRefusal::ResourceOriginMismatch)?;
    if advertised_origin != server_origin {
        warn!(
            server = %server_origin,
            "protected-resource document names a foreign origin"
        );
        return Err(DiscoveryRefusal::ResourceOriginMismatch);
    }
    Ok(advertised)
}

async fn checked_server(egress: &EgressGuard, server_url: &str) -> Result<Url, DiscoveryRefusal> {
    let server = Url::parse(server_url.trim()).map_err(|_| DiscoveryRefusal::ServerUrlInvalid)?;
    origin_of(server_url).ok_or(DiscoveryRefusal::ServerUrlInvalid)?;
    egress
        .check(&server)
        .await
        .map_err(|_| DiscoveryRefusal::ServerEgressRefused)?;
    Ok(server)
}

async fn checked_issuer(
    egress: &EgressGuard,
    raw_issuer: &str,
) -> Result<(Url, String), DiscoveryRefusal> {
    let issuer = Url::parse(raw_issuer.trim()).map_err(|_| DiscoveryRefusal::IssuerInvalid)?;
    let canonical = canonical_identifier(raw_issuer).ok_or(DiscoveryRefusal::IssuerInvalid)?;
    egress
        .check(&issuer)
        .await
        .map_err(|_| DiscoveryRefusal::IssuerEgressRefused)?;
    Ok((issuer, canonical))
}

async fn checked_endpoints(
    egress: &EgressGuard,
    metadata: &AuthorizationServerMetadata,
) -> Result<(), DiscoveryRefusal> {
    for endpoint in [
        Some(metadata.authorization_endpoint.as_str()),
        Some(metadata.token_endpoint.as_str()),
        metadata.registration_endpoint.as_deref(),
        metadata.revocation_endpoint.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if endpoint.len() > MAX_ENDPOINT_LEN {
            return Err(DiscoveryRefusal::EndpointEgressRefused);
        }
        let parsed = Url::parse(endpoint).map_err(|_| DiscoveryRefusal::EndpointEgressRefused)?;
        egress
            .check(&parsed)
            .await
            .map_err(|_| DiscoveryRefusal::EndpointEgressRefused)?;
    }
    Ok(())
}

async fn fetch_authorization_server(
    http: &reqwest::Client,
    egress: &EgressGuard,
    raw_issuer: &str,
) -> Result<DiscoveredAuthorizationServer, DiscoveryRefusal> {
    let (issuer, issuer_canonical) = checked_issuer(egress, raw_issuer).await?;
    let mut saw_document = false;
    for candidate in authorization_server_candidates(&issuer) {
        let Some(document) = fetch_document(http, egress, &candidate.url).await else {
            continue;
        };
        let Ok(metadata) = serde_json::from_value::<AuthorizationServerMetadata>(document.clone())
        else {
            continue;
        };
        saw_document = true;
        if canonical_identifier(&metadata.issuer).as_deref() != Some(issuer_canonical.as_str()) {
            warn!("authorisation-server metadata asserts a different issuer");
            continue;
        }
        checked_endpoints(egress, &metadata).await?;
        return Ok(DiscoveredAuthorizationServer {
            metadata,
            document,
            metadata_url: candidate.url,
            source: candidate.source,
        });
    }
    if saw_document {
        Err(DiscoveryRefusal::IssuerMismatch)
    } else {
        Err(DiscoveryRefusal::MetadataUnavailable)
    }
}

pub async fn resolve(
    http: &reqwest::Client,
    egress: &EgressGuard,
    server_url: &str,
    configured_issuer: &str,
) -> Result<ResolvedAuthorizationServer, DiscoveryRefusal> {
    let server = checked_server(egress, server_url).await?;
    let server_origin = server.origin().ascii_serialization();
    let (_, issuer_canonical) = checked_issuer(egress, configured_issuer).await?;

    let (prm, _) = fetch_protected_resource(http, egress, &server, None).await;
    let (resource, prm_scopes, prm_present) = match prm {
        Some(found) => {
            let advertised = checked_resource(&found.metadata, &server_origin)?;
            let names_configured_issuer = found
                .metadata
                .authorization_servers
                .iter()
                .filter_map(|candidate| canonical_identifier(candidate))
                .any(|candidate| candidate == issuer_canonical);
            if !found.metadata.authorization_servers.is_empty() && !names_configured_issuer {
                warn!(
                    server = %server_origin,
                    "protected-resource document names no configured authorisation server"
                );
                return Err(DiscoveryRefusal::AuthorizationServerNotConfigured);
            }
            (advertised, found.metadata.scopes_supported, true)
        }
        None => (
            canonical_identifier(server_url).ok_or(DiscoveryRefusal::ServerUrlInvalid)?,
            Vec::new(),
            false,
        ),
    };

    let metadata = fetch_authorization_server(http, egress, configured_issuer)
        .await?
        .metadata;

    if !metadata
        .code_challenge_methods_supported
        .iter()
        .any(|method| method == PKCE_S256)
    {
        return Err(DiscoveryRefusal::PkceUnsupported);
    }

    let scopes_supported = if prm_scopes.is_empty() {
        metadata.scopes_supported.clone()
    } else {
        prm_scopes
    };

    Ok(ResolvedAuthorizationServer {
        metadata,
        resource,
        scopes_supported,
        protected_resource_metadata_present: prm_present,
    })
}

pub async fn discover(
    http: &reqwest::Client,
    egress: &EgressGuard,
    server_url: &str,
    resource_metadata_url: Option<&str>,
) -> Result<AuthorizationDiscovery, DiscoveryRefusal> {
    let server = checked_server(egress, server_url).await?;
    let server_origin = server.origin().ascii_serialization();
    let (prm, pointer_rejected) =
        fetch_protected_resource(http, egress, &server, resource_metadata_url).await;
    let protected_resource = prm.ok_or(DiscoveryRefusal::ProtectedResourceUnavailable)?;
    checked_resource(&protected_resource.metadata, &server_origin)?;

    let mut refusal = DiscoveryRefusal::AuthorizationServerNotAdvertised;
    for issuer in &protected_resource.metadata.authorization_servers {
        match fetch_authorization_server(http, egress, issuer).await {
            Ok(authorization_server) => {
                return Ok(AuthorizationDiscovery {
                    issuer: issuer.trim().to_string(),
                    protected_resource,
                    pointer_rejected,
                    authorization_server,
                });
            }
            Err(next) => refusal = next,
        }
    }
    Err(refusal)
}

async fn fetch_document(http: &reqwest::Client, egress: &EgressGuard, url: &str) -> Option<Value> {
    let parsed = Url::parse(url).ok()?;
    let request = http
        .get(parsed)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(HEADER_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION);
    let response = egress.send(request).await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    match read_body_capped(response, MAX_METADATA_BYTES).await {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .ok()
            .filter(Value::is_object),
        Err(CappedBodyError::TooLarge { .. } | CappedBodyError::Transport(_)) => None,
    }
}

#[cfg(test)]
#[path = "discovery_tests.rs"]
mod tests;
