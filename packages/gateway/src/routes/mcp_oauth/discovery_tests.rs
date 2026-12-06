use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::*;
use crate::routes::mcp_oauth::broker_http_client;

#[derive(Clone, Default)]
struct Served {
    documents: Arc<HashMap<String, Value>>,
    seen: Arc<Mutex<Vec<String>>>,
    protocol_headers: Arc<Mutex<Vec<Option<String>>>>,
}

impl Served {
    fn seen(&self) -> Vec<String> {
        self.seen
            .lock()
            .map(|seen| seen.clone())
            .unwrap_or_default()
    }
}

async fn serve_document(State(served): State<Served>, uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().to_string();
    if let Ok(mut seen) = served.seen.lock() {
        seen.push(path.clone());
    }
    if let Ok(mut recorded) = served.protocol_headers.lock() {
        recorded.push(
            headers
                .get(HEADER_PROTOCOL_VERSION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        );
    }
    match served.documents.get(&path) {
        Some(document) => axum::Json(document.clone()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn spawn(build: impl FnOnce(&str) -> HashMap<String, Value>) -> (String, Served) {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let origin = format!(
        "http://127.0.0.1:{}",
        listener.local_addr().expect("addr").port()
    );
    let served = Served {
        documents: Arc::new(build(&origin)),
        ..Served::default()
    };
    let router = Router::new()
        .fallback(serve_document)
        .with_state(served.clone());
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    (origin, served)
}

fn authorization_server_document(issuer: &str) -> Value {
    json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/authorize"),
        "token_endpoint": format!("{issuer}/token"),
        "registration_endpoint": format!("{issuer}/register"),
        "service_documentation": "https://docs.example.com/oauth",
        "code_challenge_methods_supported": ["S256"],
        "authorization_grant_profiles_supported": ["urn:ietf:params:oauth:grant-profile:id-jag"],
        "client_id_metadata_document_supported": true,
    })
}

fn protected_resource_document(resource: &str, issuers: &[String]) -> Value {
    json!({
        "resource": resource,
        "authorization_servers": issuers,
        "scopes_supported": ["read"],
    })
}

async fn run_discover(
    origin: &str,
    pointer: Option<&str>,
) -> Result<AuthorizationDiscovery, DiscoveryRefusal> {
    discover(
        &broker_http_client(),
        &EgressGuard::allowing_private(),
        &format!("{origin}/mcp"),
        pointer,
    )
    .await
}

#[test]
fn canonical_identifier_drops_a_trailing_slash_and_default_port() {
    assert_eq!(
        canonical_identifier("https://mcp.example.com/mcp/"),
        Some("https://mcp.example.com/mcp".to_string())
    );
    assert_eq!(
        canonical_identifier("https://mcp.example.com:443/mcp"),
        Some("https://mcp.example.com/mcp".to_string())
    );
    assert_eq!(
        canonical_identifier("https://MCP.Example.com/mcp"),
        Some("https://mcp.example.com/mcp".to_string())
    );
}

#[test]
fn canonical_identifier_refuses_an_opaque_url() {
    assert_eq!(canonical_identifier("mailto:someone@example.com"), None);
    assert_eq!(canonical_identifier("not a url"), None);
}

#[test]
fn canonical_identifier_keeps_the_issuer_path() {
    assert_ne!(
        canonical_identifier("https://mcp.grafana.com/mcp"),
        canonical_identifier("https://mcp.grafana.com")
    );
}

#[test]
fn protected_resource_metadata_is_probed_by_path_insertion_before_the_root() {
    let server = Url::parse("https://api.githubcopilot.com/mcp/").expect("url");
    assert_eq!(
        protected_resource_candidates(&server),
        vec![
            "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp".to_string(),
            "https://api.githubcopilot.com/.well-known/oauth-protected-resource".to_string(),
        ]
    );
    let root = Url::parse("https://mcp.example.com").expect("url");
    assert_eq!(
        protected_resource_candidates(&root),
        vec!["https://mcp.example.com/.well-known/oauth-protected-resource".to_string()]
    );
}

#[test]
fn an_issuer_with_a_path_is_probed_in_the_mcp_specification_order() {
    let issuer = Url::parse("https://auth.example.com/tenant1").expect("url");
    let urls: Vec<(String, MetadataSource)> = authorization_server_candidates(&issuer)
        .into_iter()
        .map(|candidate| (candidate.url, candidate.source))
        .collect();
    assert_eq!(
        urls,
        vec![
            (
                "https://auth.example.com/.well-known/oauth-authorization-server/tenant1"
                    .to_string(),
                MetadataSource::OauthAuthorizationServer
            ),
            (
                "https://auth.example.com/.well-known/openid-configuration/tenant1".to_string(),
                MetadataSource::OpenidConfiguration
            ),
            (
                "https://auth.example.com/tenant1/.well-known/openid-configuration".to_string(),
                MetadataSource::OpenidConfigurationAppended
            ),
        ]
    );
}

#[test]
fn an_issuer_without_a_path_is_probed_at_the_two_root_documents_only() {
    let issuer = Url::parse("https://auth.example.com/").expect("url");
    let urls: Vec<String> = authorization_server_candidates(&issuer)
        .into_iter()
        .map(|candidate| candidate.url)
        .collect();
    assert_eq!(
        urls,
        vec![
            "https://auth.example.com/.well-known/oauth-authorization-server".to_string(),
            "https://auth.example.com/.well-known/openid-configuration".to_string(),
        ]
    );
}

#[test]
fn rfc_8414_metadata_is_never_probed_by_appending_to_the_issuer_path() {
    let issuer = Url::parse("https://auth.example.com/tenant1").expect("url");
    assert!(
        authorization_server_candidates(&issuer)
            .iter()
            .all(|candidate| candidate.url
                != "https://auth.example.com/tenant1/.well-known/oauth-authorization-server")
    );
}

#[tokio::test]
async fn discovery_follows_the_protected_resource_to_its_advertised_authorisation_server() {
    let (origin, served) = spawn(|origin| {
        let issuer = format!("{origin}/as");
        HashMap::from([
            (
                "/.well-known/oauth-protected-resource/mcp".to_string(),
                protected_resource_document(
                    &format!("{origin}/mcp"),
                    std::slice::from_ref(&issuer),
                ),
            ),
            (
                "/.well-known/oauth-authorization-server/as".to_string(),
                authorization_server_document(&issuer),
            ),
        ])
    })
    .await;

    let found = run_discover(&origin, None).await.expect("discovered");
    assert_eq!(found.issuer, format!("{origin}/as"));
    assert!(!found.pointer_rejected);
    assert_eq!(
        found.authorization_server.source,
        MetadataSource::OauthAuthorizationServer
    );
    assert_eq!(
        found.authorization_server.metadata_url,
        format!("{origin}/.well-known/oauth-authorization-server/as")
    );
    assert_eq!(
        found.protected_resource.metadata_url,
        format!("{origin}/.well-known/oauth-protected-resource/mcp")
    );
    assert!(found.authorization_server.metadata.cimd_supported);
    assert_eq!(
        found.authorization_server.document["issuer"],
        json!(format!("{origin}/as"))
    );
    assert!(
        served
            .protocol_headers
            .lock()
            .map(|headers| headers
                .iter()
                .all(|value| value.as_deref() == Some(MCP_PROTOCOL_VERSION)))
            .unwrap_or(false)
    );
}

#[tokio::test]
async fn an_issuer_with_a_path_falls_back_to_appended_openid_configuration_last() {
    let (origin, served) = spawn(|origin| {
        let issuer = format!("{origin}/realms/acme");
        HashMap::from([
            (
                "/.well-known/oauth-protected-resource/mcp".to_string(),
                protected_resource_document(
                    &format!("{origin}/mcp"),
                    std::slice::from_ref(&issuer),
                ),
            ),
            (
                "/realms/acme/.well-known/openid-configuration".to_string(),
                authorization_server_document(&issuer),
            ),
        ])
    })
    .await;

    let found = run_discover(&origin, None).await.expect("discovered");
    assert_eq!(
        found.authorization_server.source,
        MetadataSource::OpenidConfigurationAppended
    );
    assert_eq!(
        served.seen(),
        vec![
            "/.well-known/oauth-protected-resource/mcp".to_string(),
            "/.well-known/oauth-authorization-server/realms/acme".to_string(),
            "/.well-known/openid-configuration/realms/acme".to_string(),
            "/realms/acme/.well-known/openid-configuration".to_string(),
        ]
    );
}

#[tokio::test]
async fn a_same_origin_resource_metadata_pointer_is_read_first() {
    let (origin, served) = spawn(|origin| {
        HashMap::from([
            (
                "/custom/prm".to_string(),
                protected_resource_document(&format!("{origin}/mcp"), &[origin.to_string()]),
            ),
            (
                "/.well-known/oauth-authorization-server".to_string(),
                authorization_server_document(origin),
            ),
        ])
    })
    .await;

    let pointer = format!("{origin}/custom/prm");
    let found = run_discover(&origin, Some(&pointer))
        .await
        .expect("discovered");
    assert_eq!(found.protected_resource.metadata_url, pointer);
    assert_eq!(
        served.seen().first().map(String::as_str),
        Some("/custom/prm")
    );
}

#[tokio::test]
async fn a_cross_origin_resource_metadata_pointer_is_refused_and_reported() {
    let (origin, served) = spawn(|origin| {
        HashMap::from([
            (
                "/.well-known/oauth-protected-resource/mcp".to_string(),
                protected_resource_document(&format!("{origin}/mcp"), &[origin.to_string()]),
            ),
            (
                "/.well-known/oauth-authorization-server".to_string(),
                authorization_server_document(origin),
            ),
        ])
    })
    .await;

    let found = run_discover(&origin, Some("https://attacker.example/prm"))
        .await
        .expect("discovered");
    assert!(found.pointer_rejected);
    assert_eq!(
        served.seen().first().map(String::as_str),
        Some("/.well-known/oauth-protected-resource/mcp")
    );
}

#[tokio::test]
async fn metadata_asserting_a_different_issuer_is_refused() {
    let (origin, _served) = spawn(|origin| {
        HashMap::from([
            (
                "/.well-known/oauth-protected-resource/mcp".to_string(),
                protected_resource_document(&format!("{origin}/mcp"), &[origin.to_string()]),
            ),
            (
                "/.well-known/oauth-authorization-server".to_string(),
                authorization_server_document("https://impostor.example.com"),
            ),
        ])
    })
    .await;

    let refusal = run_discover(&origin, None).await.expect_err("refused");
    assert_eq!(refusal, DiscoveryRefusal::IssuerMismatch);
}

#[tokio::test]
async fn a_server_without_protected_resource_metadata_is_refused() {
    let (origin, _served) = spawn(|_| HashMap::new()).await;
    let refusal = run_discover(&origin, None).await.expect_err("refused");
    assert_eq!(refusal, DiscoveryRefusal::ProtectedResourceUnavailable);
}

#[tokio::test]
async fn a_protected_resource_naming_a_foreign_origin_is_refused() {
    let (origin, _served) = spawn(|origin| {
        HashMap::from([(
            "/.well-known/oauth-protected-resource/mcp".to_string(),
            protected_resource_document("https://elsewhere.example.com/mcp", &[origin.to_string()]),
        )])
    })
    .await;
    let refusal = run_discover(&origin, None).await.expect_err("refused");
    assert_eq!(refusal, DiscoveryRefusal::ResourceOriginMismatch);
}

#[tokio::test]
async fn a_protected_resource_naming_no_authorisation_server_is_refused() {
    let (origin, _served) = spawn(|origin| {
        HashMap::from([(
            "/.well-known/oauth-protected-resource/mcp".to_string(),
            protected_resource_document(&format!("{origin}/mcp"), &[]),
        )])
    })
    .await;
    let refusal = run_discover(&origin, None).await.expect_err("refused");
    assert_eq!(refusal, DiscoveryRefusal::AuthorizationServerNotAdvertised);
}

#[tokio::test]
async fn a_private_target_is_refused_before_any_request_under_the_public_guard() {
    let refusal = discover(
        &broker_http_client(),
        &EgressGuard::public_only(),
        "https://10.0.0.5/mcp",
        None,
    )
    .await
    .expect_err("refused");
    assert_eq!(refusal, DiscoveryRefusal::ServerEgressRefused);
}
