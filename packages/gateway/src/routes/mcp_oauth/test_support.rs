use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use secrecy::SecretString;
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

use crate::crypto::RootKek;
use crate::ids::{TenantId, UserId};

use super::client::{McpOauthClientConfig, RegistrationMode, StubClientDirectory};
use super::egress::EgressGuard;
use super::session::BrokerSessionCodec;
use super::transaction::InMemoryTransactionStore;
use super::vault::RecordingVault;
use super::{
    BeginAuthorizationRequest, LaunchParams, McpOauthBroker, begin_authorization,
    launch_authorization,
};

const TENANT_A: Uuid = Uuid::from_u128(0x11111111_1111_4111_8111_111111111111);
const TENANT_FOREIGN: Uuid = Uuid::from_u128(0x22222222_2222_4222_8222_222222222222);
const VICTIM: Uuid = Uuid::from_u128(0x33333333_3333_4333_8333_333333333333);
const ATTACKER: Uuid = Uuid::from_u128(0x44444444_4444_4444_8444_444444444444);

pub fn tenant_a() -> TenantId {
    TenantId::new(TENANT_A)
}

pub fn tenant_foreign() -> TenantId {
    TenantId::new(TENANT_FOREIGN)
}

pub fn victim() -> UserId {
    UserId::new(VICTIM)
}

pub fn attacker() -> UserId {
    UserId::new(ATTACKER)
}

pub fn kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(RootKek::from_secret(&SecretString::from(
        "0123456789abcdef0123456789abcdef0123456789abcdef".to_string(),
    ))?))
}

#[derive(Clone, Default)]
pub struct CapturedLog(Arc<Mutex<Vec<u8>>>);

impl CapturedLog {
    #[must_use]
    pub fn text(&self) -> String {
        self.0
            .lock()
            .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
            .unwrap_or_default()
    }
}

impl std::io::Write for CapturedLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

#[derive(Clone)]
pub struct MockProvider {
    pub base: Url,
    pub behaviour: Arc<MockBehaviour>,
    registrations: Arc<Mutex<Vec<Value>>>,
    token_requests: Arc<Mutex<Vec<String>>>,
    token_accept_headers: Arc<Mutex<Vec<Option<String>>>>,
    token_authorization_headers: Arc<Mutex<Vec<Option<String>>>>,
    revocation_requests: Arc<Mutex<Vec<String>>>,
    revocation_authorization_headers: Arc<Mutex<Vec<Option<String>>>>,
    metadata_requests: Arc<AtomicUsize>,
}

impl MockProvider {
    #[must_use]
    pub fn token_authorization_headers(&self) -> Vec<Option<String>> {
        self.token_authorization_headers
            .lock()
            .map(|recorded| recorded.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn metadata_request_count(&self) -> usize {
        self.metadata_requests.load(Ordering::SeqCst)
    }

    #[must_use]
    pub fn revocation_request_forms(&self) -> Vec<Vec<(String, String)>> {
        self.revocation_requests
            .lock()
            .map(|recorded| {
                recorded
                    .iter()
                    .map(|body| {
                        url::form_urlencoded::parse(body.as_bytes())
                            .into_owned()
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    #[must_use]
    pub fn revocation_authorization_headers(&self) -> Vec<Option<String>> {
        self.revocation_authorization_headers
            .lock()
            .map(|recorded| recorded.clone())
            .unwrap_or_default()
    }
    #[must_use]
    pub fn registration_requests(&self) -> Vec<Value> {
        self.registrations
            .lock()
            .map(|recorded| recorded.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn token_request_forms(&self) -> Vec<Vec<(String, String)>> {
        self.token_requests
            .lock()
            .map(|recorded| {
                recorded
                    .iter()
                    .map(|body| {
                        url::form_urlencoded::parse(body.as_bytes())
                            .into_owned()
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    #[must_use]
    pub fn token_request_accept_headers(&self) -> Vec<Option<String>> {
        self.token_accept_headers
            .lock()
            .map(|recorded| recorded.clone())
            .unwrap_or_default()
    }
}

#[derive(Default)]
pub struct MockBehaviour {
    pub prm_resource_override: Option<String>,
    pub prm_authorization_servers_override: Option<Vec<String>>,
    pub as_issuer_override: Option<String>,
    pub token_access_token: Option<String>,
    pub token_issues_refresh: bool,
    pub prm_absent: bool,
    pub pkce_methods_absent: bool,
    pub pkce_methods_override: Option<Vec<String>>,
    pub cimd_supported_override: Option<bool>,
    pub registration_endpoint_absent: bool,
    pub registration_status: Option<u16>,
    pub registration_body_raw: Option<String>,
    pub token_status: Option<u16>,
    pub token_body_raw: Option<String>,
    pub token_content_type: Option<String>,
    pub revocation_status: Option<u16>,
    pub revocation_body_raw: Option<String>,
    pub revocation_endpoint_absent: bool,
}

pub async fn spawn_mock_provider(behaviour: MockBehaviour) -> anyhow::Result<MockProvider> {
    let behaviour = Arc::new(behaviour);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let addr = listener.local_addr()?;
    let base = Url::parse(&format!("http://127.0.0.1:{}", addr.port()))?;
    let registrations = Arc::new(Mutex::new(Vec::new()));
    let token_requests = Arc::new(Mutex::new(Vec::new()));
    let token_accept_headers = Arc::new(Mutex::new(Vec::new()));
    let token_authorization_headers = Arc::new(Mutex::new(Vec::new()));
    let revocation_requests = Arc::new(Mutex::new(Vec::new()));
    let revocation_authorization_headers = Arc::new(Mutex::new(Vec::new()));
    let metadata_requests = Arc::new(AtomicUsize::new(0));

    let router = Router::new()
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(mock_protected_resource),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(mock_authorization_server),
        )
        .route("/register", post(mock_register))
        .route("/token", post(mock_token))
        .route("/revoke", post(mock_revoke))
        .with_state(MockState {
            base: base.clone(),
            behaviour: behaviour.clone(),
            registrations: registrations.clone(),
            token_requests: token_requests.clone(),
            token_accept_headers: token_accept_headers.clone(),
            token_authorization_headers: token_authorization_headers.clone(),
            revocation_requests: revocation_requests.clone(),
            revocation_authorization_headers: revocation_authorization_headers.clone(),
            metadata_requests: metadata_requests.clone(),
            issued: Arc::new(AtomicUsize::new(0)),
        });

    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    Ok(MockProvider {
        base,
        behaviour,
        registrations,
        token_requests,
        token_accept_headers,
        token_authorization_headers,
        revocation_requests,
        revocation_authorization_headers,
        metadata_requests,
    })
}

#[derive(Clone)]
pub struct MockState {
    base: Url,
    behaviour: Arc<MockBehaviour>,
    registrations: Arc<Mutex<Vec<Value>>>,
    token_requests: Arc<Mutex<Vec<String>>>,
    token_accept_headers: Arc<Mutex<Vec<Option<String>>>>,
    token_authorization_headers: Arc<Mutex<Vec<Option<String>>>>,
    revocation_requests: Arc<Mutex<Vec<String>>>,
    revocation_authorization_headers: Arc<Mutex<Vec<Option<String>>>>,
    metadata_requests: Arc<AtomicUsize>,
    issued: Arc<AtomicUsize>,
}

async fn mock_revoke(
    State(state): State<MockState>,
    headers: axum::http::HeaderMap,
    body: String,
) -> axum::response::Response {
    if let Ok(mut recorded) = state.revocation_requests.lock() {
        recorded.push(body);
    }
    if let Ok(mut recorded) = state.revocation_authorization_headers.lock() {
        recorded.push(
            headers
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        );
    }
    let status = state
        .behaviour
        .revocation_status
        .and_then(|code| StatusCode::from_u16(code).ok())
        .unwrap_or(StatusCode::OK);
    let payload = state
        .behaviour
        .revocation_body_raw
        .clone()
        .unwrap_or_default();
    (
        status,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        payload,
    )
        .into_response()
}

async fn mock_protected_resource(State(state): State<MockState>) -> axum::response::Response {
    state.metadata_requests.fetch_add(1, Ordering::SeqCst);
    if state.behaviour.prm_absent {
        return axum::http::StatusCode::NOT_FOUND.into_response();
    }
    let origin = state.base.origin().ascii_serialization();
    let resource = state
        .behaviour
        .prm_resource_override
        .clone()
        .unwrap_or_else(|| format!("{origin}/mcp"));
    let servers = state
        .behaviour
        .prm_authorization_servers_override
        .clone()
        .unwrap_or_else(|| vec![origin.clone()]);
    axum::Json(json!({
        "resource": resource,
        "authorization_servers": servers,
        "scopes_supported": ["read", "write"],
        "bearer_methods_supported": ["header"],
    }))
    .into_response()
}

async fn mock_authorization_server(State(state): State<MockState>) -> axum::response::Response {
    state.metadata_requests.fetch_add(1, Ordering::SeqCst);
    let origin = state.base.origin().ascii_serialization();
    let issuer = state
        .behaviour
        .as_issuer_override
        .clone()
        .unwrap_or_else(|| origin.clone());
    let mut document = json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{origin}/authorize"),
        "token_endpoint": format!("{origin}/token"),
        "scopes_supported": ["read", "write"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "authorization_response_iss_parameter_supported": true,
        "client_id_metadata_document_supported":
            state.behaviour.cimd_supported_override.unwrap_or(true),
    });
    if let Some(map) = document.as_object_mut() {
        if !state.behaviour.revocation_endpoint_absent {
            map.insert(
                "revocation_endpoint".to_string(),
                json!(format!("{origin}/revoke")),
            );
        }
        if !state.behaviour.registration_endpoint_absent {
            map.insert(
                "registration_endpoint".to_string(),
                json!(format!("{origin}/register")),
            );
        }
        if !state.behaviour.pkce_methods_absent {
            let methods = state
                .behaviour
                .pkce_methods_override
                .clone()
                .unwrap_or_else(|| vec!["S256".to_string()]);
            map.insert(
                "code_challenge_methods_supported".to_string(),
                json!(methods),
            );
        }
    }
    axum::Json(document).into_response()
}

async fn mock_register(
    State(state): State<MockState>,
    body: axum::body::Bytes,
) -> axum::response::Response {
    if let Ok(mut recorded) = state.registrations.lock() {
        recorded.push(serde_json::from_slice(&body).unwrap_or(Value::Null));
    }
    let issued = state.issued.fetch_add(1, Ordering::SeqCst) + 1;
    let status = state
        .behaviour
        .registration_status
        .and_then(|code| StatusCode::from_u16(code).ok())
        .unwrap_or(StatusCode::CREATED);
    let payload = state
        .behaviour
        .registration_body_raw
        .clone()
        .unwrap_or_else(|| {
            json!({
                "client_id": format!("{DCR_CLIENT_ID_PREFIX}{issued}"),
                "client_secret": format!("{DCR_CLIENT_SECRET_PREFIX}{issued}"),
                "token_endpoint_auth_method": "client_secret_post",
            })
            .to_string()
        });
    (
        status,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        payload,
    )
        .into_response()
}

async fn mock_token(
    State(state): State<MockState>,
    headers: axum::http::HeaderMap,
    body: String,
) -> axum::response::Response {
    if let Ok(mut recorded) = state.token_requests.lock() {
        recorded.push(body);
    }
    if let Ok(mut recorded) = state.token_accept_headers.lock() {
        recorded.push(
            headers
                .get(axum::http::header::ACCEPT)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        );
    }
    if let Ok(mut recorded) = state.token_authorization_headers.lock() {
        recorded.push(
            headers
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        );
    }
    if let Some(raw) = state.behaviour.token_body_raw.clone() {
        let status = state
            .behaviour
            .token_status
            .and_then(|code| StatusCode::from_u16(code).ok())
            .unwrap_or(StatusCode::OK);
        let content_type = state
            .behaviour
            .token_content_type
            .clone()
            .unwrap_or_else(|| "application/json".to_string());
        return (
            status,
            [(axum::http::header::CONTENT_TYPE, content_type)],
            raw,
        )
            .into_response();
    }
    let origin = state.base.origin().ascii_serialization();
    let access_token = state
        .behaviour
        .token_access_token
        .clone()
        .unwrap_or_else(|| unsigned_jwt_with_audience(&format!("{origin}/mcp")));
    let mut body = json!({
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": 3600,
        "scope": "read write",
    });
    if state.behaviour.token_issues_refresh
        && let Some(map) = body.as_object_mut()
    {
        map.insert("refresh_token".to_string(), json!("refresh-abc"));
    }
    axum::Json(body).into_response()
}

pub fn unsigned_jwt_with_audience(audience: &str) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(
        json!({ "aud": audience, "sub": "provider-user", "exp": 4102444800i64 }).to_string(),
    );
    format!("{header}.{payload}.")
}

pub const GATEWAY_URL: &str = "https://gateway.example.com";
pub const SERVER_NAME: &str = "jira";
pub const DCR_CLIENT_ID_PREFIX: &str = "dcr-issued-client-";
pub const DCR_CLIENT_SECRET_PREFIX: &str = "dcr-issued-secret-";

pub fn client_config(provider: &MockProvider) -> McpOauthClientConfig {
    McpOauthClientConfig {
        id: "client-1".to_string(),
        label: "Jira".to_string(),
        issuer: provider.base.origin().ascii_serialization(),
        registration_mode: RegistrationMode::PreRegistered,
        client_id: "pasted-client-id".to_string(),
        client_secret: Some(SecretString::from("pasted-client-secret".to_string())),
        token_endpoint_auth_method: "client_secret_post".to_string(),
        cimd_document_url: None,
        redirect_uri: format!("{GATEWAY_URL}/mcp/oauth/callback"),
        default_scopes: vec!["read".to_string(), "write".to_string()],
        supports_refresh_token: true,
        enabled: true,
        server_url: format!("{}/mcp", provider.base.origin().ascii_serialization()),
        mcp_server_id: Some("server-1".to_string()),
        gateway_url: Url::parse(GATEWAY_URL).ok(),
    }
}

pub struct Harness {
    pub broker: McpOauthBroker,
    pub vault: Arc<RecordingVault>,
    pub provider: MockProvider,
}

pub async fn harness_with(behaviour: MockBehaviour) -> anyhow::Result<Harness> {
    let provider = spawn_mock_provider(behaviour).await?;
    harness_for(provider, tenant_a()).await
}

pub async fn harness_for(provider: MockProvider, tenant: TenantId) -> anyhow::Result<Harness> {
    let config = client_config(&provider);
    harness_with_config(provider, tenant, config).await
}

pub async fn harness_with_config(
    provider: MockProvider,
    tenant: TenantId,
    config: McpOauthClientConfig,
) -> anyhow::Result<Harness> {
    let vault = Arc::new(RecordingVault::new());
    let directory = StubClientDirectory::new(tenant, SERVER_NAME, config);
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: vault.clone(),
        directory: Arc::new(directory),
        sessions: BrokerSessionCodec::new(kek()?),
    };
    Ok(Harness {
        broker,
        vault,
        provider,
    })
}

pub async fn begin(
    harness: &Harness,
    tenant: TenantId,
    user: UserId,
) -> Result<super::BeginAuthorizationResult, super::BrokerRefusal> {
    begin_authorization(
        &harness.broker,
        tenant,
        user,
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
}

pub async fn launch(
    harness: &Harness,
    begun: &super::BeginAuthorizationResult,
) -> anyhow::Result<(Url, String)> {
    let launch_url = Url::parse(&begun.launch_url)?;
    let secret = launch_url
        .query_pairs()
        .find(|(k, _)| k == "lt")
        .map(|(_, v)| v.to_string())
        .ok_or_else(|| anyhow::anyhow!("launch url carries no one-time launch token"))?;
    let outcome = launch_authorization(
        &harness.broker,
        LaunchParams {
            authorization_id: begun.authorization_id,
            launch_token: secret,
        },
    )
    .await
    .map_err(|refusal| anyhow::anyhow!("launch refused: {refusal:?}"))?;
    Ok((
        Url::parse(&outcome.redirect_to)?,
        outcome.session_cookie_value,
    ))
}

pub fn state_of(authorize_url: &Url) -> Option<String> {
    authorize_url
        .query_pairs()
        .find(|(k, _)| k == "state")
        .map(|(_, v)| v.to_string())
}
