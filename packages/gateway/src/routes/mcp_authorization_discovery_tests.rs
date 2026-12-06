use std::net::SocketAddr;

use axum::body::Body;
use axum::http::Request;
use secrecy::SecretString;
use serde_json::json;
use tower::ServiceExt;
use url::Url;
use uuid::Uuid;

use super::*;
use crate::crypto::RootKek;
use crate::ids::TenantId;
use crate::routes::console_internal::MCP_AUTHORIZATION_DISCOVERIES_PATH;
use crate::routes::mcp_oauth::broker_http_client;
use crate::routes::mcp_oauth::client::{
    McpOauthClientConfig, RegistrationMode, StubClientDirectory,
};
use crate::routes::mcp_oauth::egress::EgressGuard;
use crate::routes::mcp_oauth::session::BrokerSessionCodec;
use crate::routes::mcp_oauth::transaction::InMemoryTransactionStore;
use crate::routes::mcp_oauth::vault::RecordingVault;

const EXCHANGES: &str = include_str!(
    "../../../platform-core/test/fixtures/internal-api/console-gateway.exchanges.json"
);
const SERVICE_TOKEN: &str = "svc-token-0123456789abcdef0123456789abcdef";

#[derive(Clone)]
struct RouteState {
    service_token: ConsoleToGatewayToken,
    broker: Arc<McpOauthBroker>,
}

impl axum::extract::FromRef<RouteState> for ConsoleToGatewayToken {
    fn from_ref(state: &RouteState) -> Self {
        state.service_token.clone()
    }
}

impl axum::extract::FromRef<RouteState> for Arc<McpOauthBroker> {
    fn from_ref(state: &RouteState) -> Self {
        state.broker.clone()
    }
}

fn unused_client_config() -> McpOauthClientConfig {
    McpOauthClientConfig {
        id: "client-1".to_string(),
        label: "Unused".to_string(),
        issuer: "https://auth.example.com".to_string(),
        registration_mode: RegistrationMode::PreRegistered,
        client_id: "unused".to_string(),
        client_secret: None,
        token_endpoint_auth_method: "none".to_string(),
        cimd_document_url: None,
        redirect_uri: "https://gateway.example.com/mcp/oauth/callback".to_string(),
        default_scopes: Vec::new(),
        supports_refresh_token: true,
        enabled: true,
        server_url: "https://auth.example.com/mcp".to_string(),
        mcp_server_id: None,
        gateway_url: Url::parse("https://gateway.example.com").ok(),
    }
}

fn broker() -> McpOauthBroker {
    let kek =
        Arc::new(RootKek::from_secret(&SecretString::from("v".repeat(32))).expect("root kek"));
    let tenant = TenantId::new(Uuid::new_v4());
    McpOauthBroker {
        http: broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(
            tenant,
            "unused",
            unused_client_config(),
        )),
        sessions: BrokerSessionCodec::new(kek),
    }
}

fn app() -> axum::Router {
    axum::Router::new()
        .route(
            MCP_AUTHORIZATION_DISCOVERIES_PATH,
            axum::routing::post(create_discovery),
        )
        .with_state(RouteState {
            service_token: ConsoleToGatewayToken(SecretString::from(SERVICE_TOKEN)),
            broker: Arc::new(broker()),
        })
}

fn request(token: Option<&str>, body: &str) -> Request<Body> {
    let mut builder = Request::builder()
        .method("POST")
        .uri(MCP_AUTHORIZATION_DISCOVERIES_PATH)
        .header("content-type", "application/json");
    if let Some(token) = token {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    builder.body(Body::from(body.to_string())).expect("request")
}

async fn send(token: Option<&str>, body: &str) -> (StatusCode, HeaderMap, Value) {
    let response = app().oneshot(request(token, body)).await.expect("response");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .expect("body");
    let value = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
    (status, headers, value)
}

async fn spawn_provider() -> String {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let origin = format!(
        "http://127.0.0.1:{}",
        listener.local_addr().expect("addr").port()
    );
    let prm = json!({
        "resource": format!("{origin}/mcp"),
        "authorization_servers": [origin.clone()],
        "scopes_supported": ["read"],
    });
    let metadata = json!({
        "issuer": origin.clone(),
        "authorization_endpoint": format!("{origin}/authorize"),
        "token_endpoint": format!("{origin}/token"),
        "code_challenge_methods_supported": ["S256"],
        "service_documentation": "https://docs.example.com/oauth",
    });
    let router = axum::Router::new()
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            axum::routing::get(move || async move { Json(prm) }),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            axum::routing::get(move || async move { Json(metadata) }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    origin
}

#[tokio::test]
async fn a_request_without_the_service_token_is_unauthenticated() {
    let (status, _, _) = send(None, r#"{"mcpServerUrl":"https://mcp.example.com/mcp"}"#).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_request_with_a_wrong_service_token_is_unauthenticated() {
    let (status, _, _) = send(
        Some("not-the-console-token"),
        r#"{"mcpServerUrl":"https://mcp.example.com/mcp"}"#,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn an_unauthenticated_request_is_refused_before_its_body_is_judged() {
    let (status, _, _) = send(None, "not json").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_body_field_outside_the_contract_is_refused() {
    let (status, _, _) = send(
        Some(SERVICE_TOKEN),
        r#"{"mcpServerUrl":"https://mcp.example.com/mcp","tenantId":"11111111-1111-4111-8111-111111111111"}"#,
    )
    .await;
    assert!(status.is_client_error(), "{status}");
    assert_ne!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_malformed_server_url_is_a_bad_request() {
    let (status, _, _) = send(Some(SERVICE_TOKEN), r#"{"mcpServerUrl":"not a url"}"#).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let long = format!(
        r#"{{"mcpServerUrl":"https://mcp.example.com/{}"}}"#,
        "a".repeat(2100)
    );
    let (status, _, _) = send(Some(SERVICE_TOKEN), &long).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_discovered_server_answers_the_metadata_chain_in_camel_case() {
    let origin = spawn_provider().await;
    let body = json!({ "mcpServerUrl": format!("{origin}/mcp") }).to_string();
    let (status, _, reply) = send(Some(SERVICE_TOKEN), &body).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply.as_object().map(|object| object.len()), Some(1));
    let value = &reply["data"];
    assert_eq!(
        value["protectedResource"]["resource"],
        json!(format!("{origin}/mcp"))
    );
    assert_eq!(value["protectedResource"]["pointerRejected"], json!(false));
    assert_eq!(value["authorizationServer"]["issuer"], json!(origin));
    assert_eq!(
        value["authorizationServer"]["metadataSource"],
        json!("oauth_authorization_server")
    );
    assert_eq!(
        value["authorizationServer"]["serviceDocumentation"],
        json!("https://docs.example.com/oauth")
    );
    assert_eq!(
        value["authorizationServer"]["idJagProfileSupported"],
        json!(false)
    );
    assert_eq!(
        value["authorizationServer"]["document"]["token_endpoint"],
        json!(format!("{origin}/token"))
    );
}

#[tokio::test]
async fn a_server_without_metadata_is_refused_with_a_house_error() {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let origin = format!(
        "http://127.0.0.1:{}",
        listener.local_addr().expect("addr").port()
    );
    tokio::spawn(async move {
        let _ = axum::serve(listener, axum::Router::new()).await;
    });
    let body = json!({ "mcpServerUrl": format!("{origin}/mcp") }).to_string();
    let (status, headers, value) = send(Some(SERVICE_TOKEN), &body).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        value["error"]["code"],
        json!(CODE_PROTECTED_RESOURCE_UNAVAILABLE)
    );
    assert_eq!(
        headers
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some(CODE_PROTECTED_RESOURCE_UNAVAILABLE)
    );
}

#[test]
fn every_refusal_maps_to_a_published_code() {
    for refusal in [
        DiscoveryRefusal::ServerEgressRefused,
        DiscoveryRefusal::IssuerEgressRefused,
        DiscoveryRefusal::EndpointEgressRefused,
        DiscoveryRefusal::ProtectedResourceUnavailable,
        DiscoveryRefusal::ResourceOriginMismatch,
        DiscoveryRefusal::AuthorizationServerNotAdvertised,
        DiscoveryRefusal::MetadataUnavailable,
        DiscoveryRefusal::IssuerMismatch,
    ] {
        let (code, message) = refusal_answer(refusal);
        assert!(
            [
                CODE_TARGET_REFUSED,
                CODE_PROTECTED_RESOURCE_UNAVAILABLE,
                CODE_PROTECTED_RESOURCE_MISMATCH,
                CODE_AUTHORIZATION_SERVER_UNAVAILABLE,
            ]
            .contains(&code)
        );
        assert!(!message.is_empty());
    }
}

fn keys_of(value: &Value) -> Vec<String> {
    let mut keys: Vec<String> = value
        .as_object()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();
    keys.sort();
    keys
}

#[tokio::test]
async fn the_answer_has_exactly_the_fields_of_the_published_exchange() {
    let exchanges: Value = serde_json::from_str(EXCHANGES).expect("exchanges parse");
    let published =
        &exchanges["exchanges"]["console.mcpAuthorizationDiscoveries.create"]["response"];
    let origin = spawn_provider().await;
    let body = json!({ "mcpServerUrl": format!("{origin}/mcp") }).to_string();
    let (status, _, value) = send(Some(SERVICE_TOKEN), &body).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(keys_of(&value), keys_of(published));
    for part in ["protectedResource", "authorizationServer"] {
        assert_eq!(keys_of(&value[part]), keys_of(&published[part]), "{part}");
    }
}
