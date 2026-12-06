mod browser_document;
pub mod client;
pub mod client_auth;
pub mod discovery;
pub mod egress;
pub mod postgres_store;
pub mod refresh;
pub mod revocation;
pub mod session;
pub mod token;
pub mod transaction;
pub mod transaction_sealing;
pub mod vault;

#[cfg(test)]
mod broker_hygiene_tests;
#[cfg(test)]
mod broker_protocol_tests;
#[cfg(test)]
mod broker_tests;
#[cfg(test)]
mod browser_page_tests;
#[cfg(test)]
mod client_registration_tests;
#[cfg(test)]
mod gateway_url_tests;
#[cfg(test)]
mod refresh_tests;
#[cfg(test)]
mod response_cap_tests;
#[cfg(any(test, feature = "testing"))]
pub mod test_support;
#[cfg(test)]
mod token_response_tests;

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ellmgate_gateway_api::mcp::{AuthorizationStatusPayload, BeginAuthorizationResult};
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tracing::warn;
use url::Url;
use uuid::Uuid;

use crate::auth::AuthedUser;
use crate::error::{BadRequestInfo, GatewayError};
use crate::ids::{TenantId, UserId};
use crate::ratelimit::RateLimiter;
use crate::state::AppState;

use client::{ClientIdentityRequest, McpOauthClientDirectory, resolve_client_identity};
use discovery::canonical_identifier;
use egress::EgressGuard;
use session::BrokerSessionCodec;
use token::{AudienceVerdict, TokenExchange, validate_token_audience};
use transaction::{AuthorizationTransaction, NewTransaction, TransactionStatus, TransactionStore};
use vault::{McpTokenVault, McpUserCredential};

pub const CALLBACK_PATH: &str = "/mcp/oauth/callback";
pub const LAUNCH_PATH_PREFIX: &str = "/mcp/oauth/launch";
const UNREADABLE_LAUNCH_LINK: &str = "launch link";
const UNREADABLE_CALLBACK: &str = "callback";
pub const SESSION_COOKIE_NAME: &str = "__Host-ellmgate_mcp_oauth";
pub const LAUNCH_TOKEN_PARAM: &str = "lt";

const SECRET_BYTES: usize = 32;
const MAX_SERVER_NAME_LEN: usize = 200;
const OAUTH_START_BUDGET_PER_MINUTE: u32 = 12;
const OAUTH_START_OPERATION: &str = "oauth_start";
const OUTBOUND_TIMEOUT: Duration = Duration::from_secs(10);
const OUTBOUND_CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

#[must_use]
pub fn canonical_server_name(raw: &str) -> Option<String> {
    let candidate = raw.trim();
    let usable = !candidate.is_empty()
        && candidate.len() <= MAX_SERVER_NAME_LEN
        && candidate
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'));
    usable.then(|| candidate.to_string())
}

#[derive(Debug)]
pub enum BrokerRefusal {
    InvalidRequest(&'static str),
    ClientUnavailable,
    DiscoveryRefused(String),
    LaunchTokenInvalid,
    SessionRequired,
    InitiatorMismatch,
    UnknownState,
    IssuerMismatch,
    ProviderError,
    AudienceRejected,
    TokenExchangeFailed,
    VaultUnavailable,
    StoreUnavailable,
}

impl BrokerRefusal {
    #[must_use]
    pub const fn browser_status(&self) -> StatusCode {
        match self {
            Self::InvalidRequest(_) => StatusCode::BAD_REQUEST,
            Self::SessionRequired | Self::LaunchTokenInvalid => StatusCode::UNAUTHORIZED,
            Self::InitiatorMismatch => StatusCode::FORBIDDEN,
            Self::UnknownState | Self::IssuerMismatch | Self::ProviderError => {
                StatusCode::BAD_REQUEST
            }
            Self::AudienceRejected => StatusCode::FORBIDDEN,
            Self::ClientUnavailable => StatusCode::NOT_FOUND,
            Self::DiscoveryRefused(_) | Self::TokenExchangeFailed => StatusCode::BAD_GATEWAY,
            Self::VaultUnavailable | Self::StoreUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }

    #[must_use]
    pub const fn browser_message(&self) -> &'static str {
        match self {
            Self::InvalidRequest(_) => "This authorisation link is not valid.",
            Self::LaunchTokenInvalid => {
                "This authorisation link has already been used or has expired. Start again from your client."
            }
            Self::SessionRequired => {
                "Open this link from the client that started the authorisation, in one browser session."
            }
            Self::InitiatorMismatch => {
                "This authorisation belongs to a different user and has been cancelled."
            }
            Self::UnknownState => "This authorisation has expired. Start again from your client.",
            Self::IssuerMismatch | Self::AudienceRejected => {
                "The response did not come from the expected service. Nothing has been saved."
            }
            Self::ProviderError => "Authorisation was not granted.",
            Self::ClientUnavailable => "This service is not configured for per-user authorisation.",
            Self::DiscoveryRefused(_) => "The service could not be reached. Try again shortly.",
            Self::TokenExchangeFailed => {
                "This authorisation could not be completed. Start again from your client. If it keeps happening, ask your administrator to check this service's connection settings."
            }
            Self::VaultUnavailable | Self::StoreUnavailable => {
                "Authorisation cannot be completed right now. Try again shortly."
            }
        }
    }

    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidRequest(_) => "invalid_request",
            Self::ClientUnavailable => "mcp_oauth_client_unavailable",
            Self::DiscoveryRefused(_) => "mcp_oauth_discovery_refused",
            Self::LaunchTokenInvalid => "mcp_oauth_launch_invalid",
            Self::SessionRequired => "mcp_oauth_session_required",
            Self::InitiatorMismatch => "mcp_oauth_initiator_mismatch",
            Self::UnknownState => "mcp_oauth_unknown_state",
            Self::IssuerMismatch => "mcp_oauth_issuer_mismatch",
            Self::ProviderError => "mcp_oauth_provider_error",
            Self::AudienceRejected => "mcp_oauth_audience_rejected",
            Self::TokenExchangeFailed => "mcp_oauth_token_exchange_failed",
            Self::VaultUnavailable => "mcp_oauth_vault_unavailable",
            Self::StoreUnavailable => "mcp_oauth_store_unavailable",
        }
    }
}

impl From<BrokerRefusal> for GatewayError {
    fn from(value: BrokerRefusal) -> Self {
        match value {
            BrokerRefusal::InvalidRequest(detail) => Self::BadRequest(BadRequestInfo::new(detail)),
            BrokerRefusal::ClientUnavailable => Self::NotFound,
            BrokerRefusal::DiscoveryRefused(_) | BrokerRefusal::TokenExchangeFailed => {
                Self::McpServerUnavailable
            }
            BrokerRefusal::SessionRequired
            | BrokerRefusal::LaunchTokenInvalid
            | BrokerRefusal::UnknownState
            | BrokerRefusal::InitiatorMismatch
            | BrokerRefusal::IssuerMismatch
            | BrokerRefusal::AudienceRejected
            | BrokerRefusal::ProviderError => Self::McpAuthorizationRequired,
            BrokerRefusal::VaultUnavailable | BrokerRefusal::StoreUnavailable => {
                Self::ServiceUnavailable
            }
        }
    }
}

pub struct McpOauthBroker {
    pub http: reqwest::Client,
    pub egress: EgressGuard,
    pub store: Arc<dyn TransactionStore>,
    pub vault: Arc<dyn McpTokenVault>,
    pub directory: Arc<dyn McpOauthClientDirectory>,
    pub sessions: BrokerSessionCodec,
}

pub fn broker_http_client() -> reqwest::Client {
    crate::outbound::client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(OUTBOUND_TIMEOUT)
        .connect_timeout(OUTBOUND_CONNECT_TIMEOUT)
        .build()
        .unwrap_or_else(|_| crate::outbound::shared_client())
}

#[derive(Debug, Deserialize)]
pub struct LaunchQuery {
    #[serde(rename = "lt", default)]
    pub launch_token: Option<String>,
}

#[derive(Debug)]
pub struct LaunchParams {
    pub authorization_id: Uuid,
    pub launch_token: String,
}

#[derive(Debug)]
pub struct LaunchOutcome {
    pub redirect_to: String,
    pub session_cookie_value: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct CallbackParams {
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub iss: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_description: Option<String>,
}

#[derive(Debug)]
pub struct CallbackOutcome {
    pub authorization_id: Uuid,
    pub server_name: String,
    pub audience: AudienceVerdict,
}

pub async fn begin_authorization(
    broker: &McpOauthBroker,
    tenant: TenantId,
    user: UserId,
    request: BeginAuthorizationRequest,
) -> Result<BeginAuthorizationResult, BrokerRefusal> {
    let server_name =
        canonical_server_name(&request.server).ok_or(BrokerRefusal::InvalidRequest("server"))?;

    let config = broker
        .directory
        .client_for_server(tenant, &server_name)
        .await
        .map_err(|_| BrokerRefusal::ClientUnavailable)?
        .filter(|config| config.enabled)
        .ok_or(BrokerRefusal::ClientUnavailable)?;

    let gateway_url = config.gateway_url.clone().ok_or_else(|| {
        warn!("mcp oauth sign-in refused: the admin console supplied no gateway url");
        BrokerRefusal::ClientUnavailable
    })?;
    verify_redirect_uri(&gateway_url, &config.redirect_uri)?;

    if config
        .mcp_server_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_none()
    {
        return Err(BrokerRefusal::ClientUnavailable);
    }

    let resolved = discovery::resolve(
        &broker.http,
        &broker.egress,
        &config.server_url,
        &config.issuer,
    )
    .await
    .map_err(|refusal| BrokerRefusal::DiscoveryRefused(refusal.to_string()))?;

    let identity = resolve_client_identity(
        &broker.http,
        &broker.egress,
        ClientIdentityRequest {
            tenant,
            config: &config,
            registration_endpoint: resolved.metadata.registration_endpoint.as_deref(),
            cimd_supported: resolved.metadata.cimd_supported,
        },
    )
    .await
    .map_err(|_| BrokerRefusal::ClientUnavailable)?;

    let scopes = if config.default_scopes.is_empty() {
        resolved.scopes_supported.clone()
    } else {
        config.default_scopes.clone()
    };

    let state = random_secret();
    let code_verifier = random_secret();
    let launch_token = random_secret();

    let transaction = AuthorizationTransaction::new(NewTransaction {
        tenant_id: tenant,
        user_id: user,
        server_name: server_name.clone(),
        mcp_server_id: config.mcp_server_id.clone(),
        resource: resolved.resource,
        issuer: resolved.metadata.issuer.clone(),
        client_id: identity.client_id,
        client_secret: identity.client_secret,
        token_endpoint_auth_method: identity.token_endpoint_auth_method,
        authorization_endpoint: resolved.metadata.authorization_endpoint.clone(),
        token_endpoint: resolved.metadata.token_endpoint.clone(),
        redirect_uri: config.redirect_uri.clone(),
        scopes,
        issuer_parameter_supported: resolved.metadata.issuer_parameter_supported,
        state,
        code_verifier,
        launch_token: launch_token.clone(),
    });

    let authorization_id = transaction.id;
    let expires_at = transaction.expires_at;
    broker
        .store
        .insert(transaction)
        .await
        .map_err(|_| BrokerRefusal::StoreUnavailable)?;

    let mut launch_url = gateway_url;
    launch_url.set_path(&format!("{LAUNCH_PATH_PREFIX}/{authorization_id}"));
    launch_url
        .query_pairs_mut()
        .append_pair(LAUNCH_TOKEN_PARAM, &launch_token);

    Ok(BeginAuthorizationResult {
        authorization_id,
        server: server_name,
        launch_url: launch_url.to_string(),
        expires_at,
    })
}

pub async fn launch_authorization(
    broker: &McpOauthBroker,
    params: LaunchParams,
) -> Result<LaunchOutcome, BrokerRefusal> {
    let transaction = broker
        .store
        .consume_launch(params.authorization_id, &params.launch_token)
        .await
        .map_err(|_| BrokerRefusal::StoreUnavailable)?
        .ok_or(BrokerRefusal::LaunchTokenInvalid)?;

    let session_cookie_value = broker
        .sessions
        .issue(transaction.tenant_id, transaction.user_id, transaction.id)
        .map_err(|_| BrokerRefusal::SessionRequired)?;

    let redirect_to = build_authorize_url(&transaction)?;

    Ok(LaunchOutcome {
        redirect_to,
        session_cookie_value,
    })
}

fn build_authorize_url(transaction: &AuthorizationTransaction) -> Result<String, BrokerRefusal> {
    let mut url = Url::parse(&transaction.authorization_endpoint)
        .map_err(|_| BrokerRefusal::DiscoveryRefused("authorization endpoint".to_string()))?;

    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(transaction.code_verifier().as_bytes()));

    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &transaction.client_id);
        query.append_pair("redirect_uri", &transaction.redirect_uri);
        query.append_pair("state", transaction.state());
        query.append_pair("code_challenge", &challenge);
        query.append_pair("code_challenge_method", "S256");
        query.append_pair("resource", &transaction.resource);
        if !transaction.scopes.is_empty() {
            query.append_pair("scope", &transaction.scopes.join(" "));
        }
    }

    Ok(url.to_string())
}

pub async fn complete_callback(
    broker: &McpOauthBroker,
    session_cookie: Option<String>,
    params: CallbackParams,
) -> Result<CallbackOutcome, BrokerRefusal> {
    let session = broker
        .sessions
        .open(session_cookie.as_deref().unwrap_or_default())
        .map_err(|_| BrokerRefusal::SessionRequired)?;

    let state = params
        .state
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(BrokerRefusal::UnknownState)?;

    let transaction = broker
        .store
        .consume_state(state)
        .await
        .map_err(|_| BrokerRefusal::StoreUnavailable)?
        .ok_or(BrokerRefusal::UnknownState)?;

    if transaction.id != session.authorization_id
        || transaction.tenant_id != session.tenant_id
        || transaction.user_id != session.user_id
    {
        fail(broker, transaction.id).await;
        warn!(
            event = "mcp_oauth_initiator_mismatch",
            "callback principal does not match the transaction initiator"
        );
        return Err(BrokerRefusal::InitiatorMismatch);
    }

    if params.error.is_some() || params.code.is_none() {
        fail(broker, transaction.id).await;
        return Err(BrokerRefusal::ProviderError);
    }

    if let Err(refusal) = verify_response_issuer(&transaction, params.iss.as_deref()) {
        fail(broker, transaction.id).await;
        return Err(refusal);
    }

    let code = params
        .code
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(BrokerRefusal::ProviderError)?;

    let exchanged = token::exchange(
        &broker.http,
        &broker.egress,
        TokenExchange {
            token_endpoint: &transaction.token_endpoint,
            form: token::authorization_code_request_form(
                code,
                transaction.code_verifier(),
                &transaction.redirect_uri,
                &transaction.resource,
            ),
            client_id: &transaction.client_id,
            client_secret: transaction.client_secret.as_ref(),
            token_endpoint_auth_method: &transaction.token_endpoint_auth_method,
            resource: &transaction.resource,
        },
    )
    .await;

    let exchanged = match exchanged {
        Ok(response) => response,
        Err(_) => {
            fail(broker, transaction.id).await;
            return Err(BrokerRefusal::TokenExchangeFailed);
        }
    };

    let audience = match validate_token_audience(
        secrecy::ExposeSecret::expose_secret(&exchanged.access_token),
        &transaction.resource,
    ) {
        Ok(verdict) => verdict,
        Err(_) => {
            fail(broker, transaction.id).await;
            return Err(BrokerRefusal::AudienceRejected);
        }
    };

    let credential = McpUserCredential {
        tenant_id: transaction.tenant_id,
        user_id: transaction.user_id,
        server_name: transaction.server_name.clone(),
        mcp_server_id: transaction.mcp_server_id.clone(),
        issuer: transaction.issuer.clone(),
        resource: transaction.resource.clone(),
        access_token: exchanged.access_token,
        refresh_token: exchanged.refresh_token,
        token_type: exchanged.token_type,
        scope: exchanged.scope,
        access_token_expires_at: exchanged.expires_at,
        refresh_token_expires_at: exchanged.refresh_expires_at,
        audience,
    };

    if broker.vault.store(credential).await.is_err() {
        fail(broker, transaction.id).await;
        warn!(
            event = "mcp_oauth_vault_unavailable",
            "per-user credential vault refused the write"
        );
        return Err(BrokerRefusal::VaultUnavailable);
    }

    if matches!(audience, AudienceVerdict::Unverifiable) {
        warn!(
            event = "mcp_oauth_audience_unverifiable",
            server = %transaction.server_name,
            "stored a per-user credential this authorisation server did not audience bind to the mcp server"
        );
    }

    let _ = broker
        .store
        .finish(transaction.id, TransactionStatus::Completed)
        .await;

    Ok(CallbackOutcome {
        authorization_id: transaction.id,
        server_name: transaction.server_name,
        audience,
    })
}

fn verify_response_issuer(
    transaction: &AuthorizationTransaction,
    iss: Option<&str>,
) -> Result<(), BrokerRefusal> {
    let expected = canonical_identifier(&transaction.issuer);
    match iss.map(str::trim).filter(|value| !value.is_empty()) {
        Some(advertised) => {
            if canonical_identifier(advertised) == expected && expected.is_some() {
                Ok(())
            } else {
                Err(BrokerRefusal::IssuerMismatch)
            }
        }
        None if transaction.issuer_parameter_supported => Err(BrokerRefusal::IssuerMismatch),
        None => Ok(()),
    }
}

async fn fail(broker: &McpOauthBroker, authorization_id: Uuid) {
    let _ = broker
        .store
        .finish(authorization_id, TransactionStatus::Failed)
        .await;
}

fn verify_redirect_uri(gateway_url: &Url, redirect_uri: &str) -> Result<(), BrokerRefusal> {
    let parsed = Url::parse(redirect_uri.trim()).map_err(|_| BrokerRefusal::ClientUnavailable)?;
    if parsed.origin() != gateway_url.origin() {
        tracing::warn!(
            expected_origin = %gateway_url.origin().ascii_serialization(),
            redirect_uri_origin = %parsed.origin().ascii_serialization(),
            "mcp oauth client redirect uri is not on the gateway url the admin console supplied"
        );
        return Err(BrokerRefusal::ClientUnavailable);
    }
    if parsed.path() != CALLBACK_PATH {
        return Err(BrokerRefusal::ClientUnavailable);
    }
    Ok(())
}

fn random_secret() -> String {
    let mut bytes = [0u8; SECRET_BYTES];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(header::COOKIE)
        .and_then(|raw| raw.to_str().ok())?
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.trim().to_string())
}

fn set_cookie_header(value: &str) -> String {
    format!("{SESSION_COOKIE_NAME}={value}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax")
}

fn clear_cookie_header() -> String {
    format!("{SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax")
}

pub fn browser_router() -> Router<AppState> {
    Router::new()
        .route(
            &format!("{LAUNCH_PATH_PREFIX}/{{authorization_id}}"),
            get(launch_handler),
        )
        .route(CALLBACK_PATH, get(callback_handler))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BeginAuthorizationRequest {
    pub server: String,
}

pub fn native_routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/mcp-servers/{serverName}/authorizations",
            post(begin_handler),
        )
        .route(
            "/api/v1/mcp-servers/{serverName}/authorizations/{authorizationId}",
            get(status_handler),
        )
}

pub async fn begin_handler(
    authed: AuthedUser,
    State(broker): State<Arc<McpOauthBroker>>,
    State(rate_limiter): State<RateLimiter>,
    Path(server): Path<String>,
) -> Result<axum::response::Response, GatewayError> {
    rate_limiter
        .check_mcp_operation(
            authed.tenant(),
            &authed.user().to_string(),
            OAUTH_START_OPERATION,
            OAUTH_START_BUDGET_PER_MINUTE,
        )
        .await?;
    let result = begin_authorization(
        &broker,
        authed.tenant(),
        authed.user(),
        BeginAuthorizationRequest { server },
    )
    .await?;
    Ok(crate::routes::house_reply::created(
        &format!(
            "/api/v1/mcp-servers/{}/authorizations/{}",
            result.server, result.authorization_id
        ),
        result,
    ))
}

pub async fn status_handler(
    authed: AuthedUser,
    State(broker): State<Arc<McpOauthBroker>>,
    Path((_server, authorization_id)): Path<(String, Uuid)>,
) -> Result<Json<ellmgate_gateway_api::common::Data<AuthorizationStatusPayload>>, GatewayError> {
    let status = broker
        .store
        .status(authed.tenant(), authed.user(), authorization_id)
        .await
        .map_err(|_| GatewayError::ServiceUnavailable)?
        .ok_or(GatewayError::NotFound)?;
    Ok(crate::routes::house_reply::data(
        AuthorizationStatusPayload {
            authorization_id,
            status: status.to_wire(),
        },
    ))
}

pub async fn launch_handler(
    State(broker): State<Arc<McpOauthBroker>>,
    authorization_id: std::result::Result<Path<Uuid>, PathRejection>,
    query: std::result::Result<Query<LaunchQuery>, QueryRejection>,
) -> Response {
    let (Ok(Path(authorization_id)), Ok(Query(query))) = (authorization_id, query) else {
        return browser_page(&BrokerRefusal::InvalidRequest(UNREADABLE_LAUNCH_LINK), None);
    };
    let Some(launch_token) = query.launch_token.filter(|value| !value.trim().is_empty()) else {
        return browser_page(&BrokerRefusal::LaunchTokenInvalid, None);
    };
    match launch_authorization(
        &broker,
        LaunchParams {
            authorization_id,
            launch_token,
        },
    )
    .await
    {
        Ok(outcome) => {
            let mut response = Response::builder()
                .status(StatusCode::FOUND)
                .header(header::LOCATION, outcome.redirect_to)
                .header(
                    header::SET_COOKIE,
                    set_cookie_header(&outcome.session_cookie_value),
                )
                .header(header::CACHE_CONTROL, "no-store")
                .body(axum::body::Body::empty())
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            response.headers_mut().insert(
                "referrer-policy",
                header::HeaderValue::from_static("no-referrer"),
            );
            response
        }
        Err(refusal) => browser_page(&refusal, None),
    }
}

pub async fn callback_handler(
    State(broker): State<Arc<McpOauthBroker>>,
    headers: HeaderMap,
    params: std::result::Result<Query<CallbackParams>, QueryRejection>,
) -> Response {
    let cookie = cookie_value(&headers, SESSION_COOKIE_NAME);
    let completed = match params {
        Ok(Query(params)) => complete_callback(&broker, cookie, params).await,
        Err(_) => Err(BrokerRefusal::InvalidRequest(UNREADABLE_CALLBACK)),
    };
    match completed {
        Ok(_) => browser_page_ok(),
        Err(refusal) => {
            warn!(
                event = "mcp_oauth_callback_refused",
                reason = refusal.code(),
                "mcp oauth callback refused"
            );
            browser_page(&refusal, Some(clear_cookie_header()))
        }
    }
}

fn browser_response(status: StatusCode) -> axum::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(
            header::CONTENT_SECURITY_POLICY,
            browser_document::content_security_policy(),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
}

fn browser_page(refusal: &BrokerRefusal, clear_cookie: Option<String>) -> Response {
    let mut builder =
        browser_response(refusal.browser_status()).header("x-ellmgate-error-code", refusal.code());
    if let Some(cookie) = clear_cookie {
        builder = builder.header(header::SET_COOKIE, cookie);
    }
    builder
        .body(axum::body::Body::from(browser_document::refusal(refusal)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn browser_page_ok() -> Response {
    browser_response(StatusCode::OK)
        .header(header::SET_COOKIE, clear_cookie_header())
        .body(axum::body::Body::from(browser_document::success()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[cfg(any(test, feature = "testing"))]
#[must_use]
pub fn broker_source_files() -> Vec<(&'static str, &'static str)> {
    vec![
        ("mcp_oauth/mod.rs", include_str!("mod.rs")),
        (
            "mcp_oauth/browser_document.rs",
            include_str!("browser_document.rs"),
        ),
        ("mcp_oauth/client.rs", include_str!("client.rs")),
        ("mcp_oauth/discovery.rs", include_str!("discovery.rs")),
        ("mcp_oauth/egress.rs", include_str!("egress.rs")),
        (
            "mcp_oauth/postgres_store.rs",
            include_str!("postgres_store.rs"),
        ),
        ("mcp_oauth/refresh.rs", include_str!("refresh.rs")),
        ("mcp_oauth/session.rs", include_str!("session.rs")),
        ("mcp_oauth/token.rs", include_str!("token.rs")),
        ("mcp_oauth/transaction.rs", include_str!("transaction.rs")),
        (
            "mcp_oauth/transaction_sealing.rs",
            include_str!("transaction_sealing.rs"),
        ),
        ("mcp_oauth/vault.rs", include_str!("vault.rs")),
    ]
}
