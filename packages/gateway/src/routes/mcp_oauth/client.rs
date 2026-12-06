use std::fmt;
use std::sync::{Arc, LazyLock};

use async_trait::async_trait;
use moka::future::Cache;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tracing::warn;
use url::Url;

use crate::admin::CONSOLE_INTERNAL_PREFIX;
use crate::http_body_limit::read_body_capped;
use crate::ids::TenantId;

use super::egress::EgressGuard;
use super::vault::REDACTED;

const MAX_REGISTRATION_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_CACHED_REGISTRATIONS: u64 = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum DirectoryError {
    #[error("oauth client directory unavailable")]
    Unavailable,
    #[error("oauth client directory returned an unreadable document")]
    Unreadable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum RegistrationError {
    #[error("dynamic client registration is not offered by this authorisation server")]
    NotOffered,
    #[error("dynamic client registration was refused")]
    Refused,
    #[error("dynamic client registration returned an unreadable document")]
    Unreadable,
    #[error("registration endpoint is not a permitted egress target")]
    EgressRefused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegistrationMode {
    PreRegistered,
    Cimd,
    Dcr,
}

impl RegistrationMode {
    #[must_use]
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim() {
            "pre_registered" => Some(Self::PreRegistered),
            "cimd" => Some(Self::Cimd),
            "dcr" => Some(Self::Dcr),
            _ => None,
        }
    }
}

#[derive(Clone)]
pub struct McpOauthClientConfig {
    pub id: String,
    pub label: String,
    pub issuer: String,
    pub registration_mode: RegistrationMode,
    pub client_id: String,
    pub client_secret: Option<SecretString>,
    pub token_endpoint_auth_method: String,
    pub cimd_document_url: Option<String>,
    pub redirect_uri: String,
    pub default_scopes: Vec<String>,
    pub supports_refresh_token: bool,
    pub enabled: bool,
    pub server_url: String,
    pub mcp_server_id: Option<String>,
    pub gateway_url: Option<Url>,
}

impl fmt::Debug for McpOauthClientConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpOauthClientConfig")
            .field("id", &self.id)
            .field("label", &self.label)
            .field("issuer", &self.issuer)
            .field("registration_mode", &self.registration_mode)
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| REDACTED),
            )
            .field(
                "token_endpoint_auth_method",
                &self.token_endpoint_auth_method,
            )
            .field("cimd_document_url", &self.cimd_document_url)
            .field("redirect_uri", &self.redirect_uri)
            .field("enabled", &self.enabled)
            .field("server_url", &self.server_url)
            .field("gateway_url", &self.gateway_url)
            .finish()
    }
}

#[async_trait]
pub trait McpOauthClientDirectory: Send + Sync {
    async fn client_for_server(
        &self,
        tenant: TenantId,
        server_name: &str,
    ) -> Result<Option<McpOauthClientConfig>, DirectoryError>;
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WireClientEnvelope {
    data: Vec<WireClient>,
}

#[must_use]
pub fn console_gateway_url(raw: &str) -> Option<Url> {
    let parsed = Url::parse(raw.trim()).ok()?;
    let is_origin = matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some_and(|host| !host.is_empty())
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.path() == "/"
        && parsed.query().is_none()
        && parsed.fragment().is_none();
    is_origin.then_some(parsed)
}

impl WireClientEnvelope {
    pub(crate) fn into_config(self) -> Result<Option<McpOauthClientConfig>, DirectoryError> {
        let Some(wire) = self.into_single()? else {
            return Ok(None);
        };
        let gateway_url = wire.gateway_url.as_deref().and_then(console_gateway_url);
        if wire.gateway_url.is_some() && gateway_url.is_none() {
            warn!("the admin console supplied a gateway url that is not an http or https origin");
        }
        let Some(registration_mode) = RegistrationMode::from_wire(&wire.registration_mode) else {
            warn!("mcp oauth client carries an unrecognised registration mode");
            return Err(DirectoryError::Unreadable);
        };
        Ok(Some(McpOauthClientConfig {
            id: wire.id,
            label: wire.label,
            issuer: wire.issuer,
            registration_mode,
            client_id: wire.client_id,
            client_secret: wire.client_secret.map(SecretString::from),
            token_endpoint_auth_method: wire.token_endpoint_auth_method,
            cimd_document_url: wire.cimd_document_url,
            redirect_uri: wire.redirect_uri,
            default_scopes: wire.default_scopes,
            supports_refresh_token: wire.supports_refresh_token,
            enabled: wire.enabled,
            server_url: wire.server_url,
            mcp_server_id: wire.mcp_server_id,
            gateway_url,
        }))
    }

    pub(crate) fn into_single(self) -> Result<Option<WireClient>, DirectoryError> {
        let mut clients = self.data.into_iter();
        let first = clients.next();
        if clients.next().is_some() {
            return Err(DirectoryError::Unreadable);
        }
        Ok(first)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WireClient {
    id: String,
    label: String,
    issuer: String,
    registration_mode: String,
    client_id: String,
    #[serde(default)]
    client_secret: Option<String>,
    token_endpoint_auth_method: String,
    #[serde(default)]
    cimd_document_url: Option<String>,
    redirect_uri: String,
    #[serde(default)]
    default_scopes: Vec<String>,
    #[serde(default)]
    supports_refresh_token: bool,
    enabled: bool,
    server_url: String,
    #[serde(default)]
    mcp_server_id: Option<String>,
    #[serde(default)]
    gateway_url: Option<String>,
}

pub struct HttpMcpOauthClientDirectory {
    http: reqwest::Client,
    base_url: String,
    service_token: SecretString,
    deployment_tenant: TenantId,
}

impl HttpMcpOauthClientDirectory {
    #[must_use]
    pub fn new(
        http: reqwest::Client,
        base_url: String,
        service_token: SecretString,
        deployment_tenant: TenantId,
    ) -> Self {
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
            service_token,
            deployment_tenant,
        }
    }
}

#[async_trait]
impl McpOauthClientDirectory for HttpMcpOauthClientDirectory {
    async fn client_for_server(
        &self,
        tenant: TenantId,
        server_name: &str,
    ) -> Result<Option<McpOauthClientConfig>, DirectoryError> {
        if tenant != self.deployment_tenant {
            warn!(
                "refusing an mcp oauth client lookup for a tenant other than the deployment tenant"
            );
            return Err(DirectoryError::Unavailable);
        }
        let url = format!(
            "{}{CONSOLE_INTERNAL_PREFIX}/mcp-oauth-clients?serverName={}",
            self.base_url,
            urlencoding::encode(server_name),
        );
        let response = crate::request_correlation::house(self.http.get(&url))
            .header(
                "authorization",
                format!("Bearer {}", self.service_token.expose_secret()),
            )
            .send()
            .await
            .map_err(|_| DirectoryError::Unavailable)?;

        if !response.status().is_success() {
            warn!(status = %response.status(), "mcp oauth client lookup rejected");
            return Err(DirectoryError::Unavailable);
        }

        let envelope: WireClientEnvelope = response
            .json()
            .await
            .map_err(|_| DirectoryError::Unreadable)?;
        envelope.into_config()
    }
}

#[cfg(any(test, feature = "testing"))]
pub struct StubClientDirectory {
    tenant: TenantId,
    server_name: String,
    config: McpOauthClientConfig,
}

#[cfg(any(test, feature = "testing"))]
impl StubClientDirectory {
    #[must_use]
    pub fn new(tenant: TenantId, server_name: &str, config: McpOauthClientConfig) -> Self {
        Self {
            tenant,
            server_name: server_name.to_string(),
            config,
        }
    }
}

#[cfg(any(test, feature = "testing"))]
#[async_trait]
impl McpOauthClientDirectory for StubClientDirectory {
    async fn client_for_server(
        &self,
        tenant: TenantId,
        server_name: &str,
    ) -> Result<Option<McpOauthClientConfig>, DirectoryError> {
        if tenant != self.tenant || server_name != self.server_name {
            return Ok(None);
        }
        Ok(Some(self.config.clone()))
    }
}

#[derive(Clone)]
pub struct ClientIdentity {
    pub client_id: String,
    pub client_secret: Option<SecretString>,
    pub token_endpoint_auth_method: String,
}

impl fmt::Debug for ClientIdentity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClientIdentity")
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| REDACTED),
            )
            .field(
                "token_endpoint_auth_method",
                &self.token_endpoint_auth_method,
            )
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum IdentityError {
    #[error("the configured oauth client carries no client identifier")]
    Incomplete,
    #[error("a CIMD client requires a hosted client-metadata document")]
    CimdDocumentMissing,
    #[error("this authorisation server does not support client-id metadata documents")]
    CimdUnsupported,
    #[error("dynamic client registration failed")]
    Registration(RegistrationError),
}

pub struct DynamicRegistrationCache {
    entries: Cache<String, ClientIdentity>,
}

impl DynamicRegistrationCache {
    #[must_use]
    pub fn with_capacity(max_entries: u64) -> Self {
        Self {
            entries: Cache::builder().max_capacity(max_entries).build(),
        }
    }

    pub async fn get(&self, key: &str) -> Option<ClientIdentity> {
        self.entries.get(key).await
    }

    pub async fn insert(&self, key: String, identity: ClientIdentity) {
        self.entries.insert(key, identity).await;
    }
}

static DYNAMIC_REGISTRATIONS: LazyLock<DynamicRegistrationCache> =
    LazyLock::new(|| DynamicRegistrationCache::with_capacity(MAX_CACHED_REGISTRATIONS));

fn registration_cache_key(tenant: TenantId, config: &McpOauthClientConfig) -> String {
    format!("{}|{}|{}", tenant, config.id, config.issuer)
}

pub struct ClientIdentityRequest<'a> {
    pub tenant: TenantId,
    pub config: &'a McpOauthClientConfig,
    pub registration_endpoint: Option<&'a str>,
    pub cimd_supported: bool,
}

pub async fn resolve_client_identity(
    http: &reqwest::Client,
    egress: &EgressGuard,
    request: ClientIdentityRequest<'_>,
) -> Result<ClientIdentity, IdentityError> {
    let config = request.config;
    match config.registration_mode {
        RegistrationMode::PreRegistered => {
            if config.client_id.trim().is_empty() {
                return Err(IdentityError::Incomplete);
            }
            Ok(ClientIdentity {
                client_id: config.client_id.clone(),
                client_secret: config.client_secret.clone(),
                token_endpoint_auth_method: config.token_endpoint_auth_method.clone(),
            })
        }
        RegistrationMode::Cimd => {
            let document = config
                .cimd_document_url
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or(IdentityError::CimdDocumentMissing)?;
            if !request.cimd_supported {
                return Err(IdentityError::CimdUnsupported);
            }
            let parsed = Url::parse(document).map_err(|_| IdentityError::CimdDocumentMissing)?;
            if parsed.scheme() != "https" {
                return Err(IdentityError::CimdDocumentMissing);
            }
            Ok(ClientIdentity {
                client_id: document.to_string(),
                client_secret: None,
                token_endpoint_auth_method: "none".to_string(),
            })
        }
        RegistrationMode::Dcr => {
            if !config.client_id.trim().is_empty() {
                return Ok(ClientIdentity {
                    client_id: config.client_id.clone(),
                    client_secret: config.client_secret.clone(),
                    token_endpoint_auth_method: config.token_endpoint_auth_method.clone(),
                });
            }
            let cache_key = registration_cache_key(request.tenant, config);
            if let Some(cached) = DYNAMIC_REGISTRATIONS.get(&cache_key).await {
                return Ok(cached);
            }
            let endpoint = request
                .registration_endpoint
                .ok_or(IdentityError::Registration(RegistrationError::NotOffered))?;
            let identity = register_dynamic_client(
                http,
                egress,
                endpoint,
                &config.redirect_uri,
                &config.default_scopes,
                &config.label,
            )
            .await
            .map_err(IdentityError::Registration)?;

            DYNAMIC_REGISTRATIONS
                .insert(cache_key, identity.clone())
                .await;
            Ok(identity)
        }
    }
}

#[must_use]
pub fn application_type_for(redirect_uri: &str) -> &'static str {
    let host = Url::parse(redirect_uri.trim())
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_ascii_lowercase));
    match host.as_deref() {
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]") => "native",
        _ => "web",
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct RegistrationRequest<'a> {
    client_name: &'a str,
    redirect_uris: [&'a str; 1],
    grant_types: [&'static str; 2],
    response_types: [&'static str; 1],
    token_endpoint_auth_method: &'static str,
    application_type: &'static str,
    scope: String,
}

impl<'a> RegistrationRequest<'a> {
    pub(crate) fn public_client(label: &'a str, redirect_uri: &'a str, scopes: &[String]) -> Self {
        Self {
            client_name: label,
            redirect_uris: [redirect_uri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: super::client_auth::METHOD_NONE,
            application_type: application_type_for(redirect_uri),
            scope: scopes.join(" "),
        }
    }
}

#[derive(Deserialize)]
struct DcrResponse {
    client_id: String,
    #[serde(default)]
    client_secret: Option<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

pub async fn register_dynamic_client(
    http: &reqwest::Client,
    egress: &EgressGuard,
    registration_endpoint: &str,
    redirect_uri: &str,
    scopes: &[String],
    label: &str,
) -> Result<ClientIdentity, RegistrationError> {
    let url = Url::parse(registration_endpoint).map_err(|_| RegistrationError::EgressRefused)?;

    let body = RegistrationRequest::public_client(label, redirect_uri, scopes);

    let response = egress
        .send(http.post(url).json(&body))
        .await
        .map_err(|error| match error {
            super::egress::EgressSendError::Refused(_) => RegistrationError::EgressRefused,
            super::egress::EgressSendError::Transport => RegistrationError::Refused,
        })?;

    if !response.status().is_success() {
        warn!(status = %response.status(), "dynamic client registration rejected");
        return Err(RegistrationError::Refused);
    }

    let bytes = read_body_capped(response, MAX_REGISTRATION_RESPONSE_BYTES)
        .await
        .map_err(|_| RegistrationError::Unreadable)?;
    let parsed: DcrResponse =
        serde_json::from_slice(&bytes).map_err(|_| RegistrationError::Unreadable)?;
    if parsed.client_id.trim().is_empty() {
        return Err(RegistrationError::Unreadable);
    }

    let auth_method = registered_auth_method(
        parsed.token_endpoint_auth_method,
        parsed.client_secret.is_some(),
    );

    Ok(ClientIdentity {
        client_id: parsed.client_id,
        client_secret: parsed.client_secret.map(SecretString::from),
        token_endpoint_auth_method: auth_method,
    })
}

pub(crate) fn registered_auth_method(stated: Option<String>, issued_secret: bool) -> String {
    match stated.filter(|value| !value.trim().is_empty()) {
        Some(method) => method,
        None if issued_secret => super::client_auth::METHOD_CLIENT_SECRET_BASIC.to_string(),
        None => super::client_auth::METHOD_NONE.to_string(),
    }
}

pub type SharedDirectory = Arc<dyn McpOauthClientDirectory>;

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
