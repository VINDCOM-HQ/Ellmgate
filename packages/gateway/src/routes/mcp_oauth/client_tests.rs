use super::*;

fn base(mode: RegistrationMode) -> McpOauthClientConfig {
    McpOauthClientConfig {
        id: "c1".to_string(),
        label: "Example".to_string(),
        issuer: "https://mcp.example.com".to_string(),
        registration_mode: mode,
        client_id: String::new(),
        client_secret: None,
        token_endpoint_auth_method: "none".to_string(),
        cimd_document_url: None,
        redirect_uri: "https://gw.example.com/mcp/oauth/callback".to_string(),
        default_scopes: vec![],
        supports_refresh_token: true,
        enabled: true,
        server_url: "https://mcp.example.com/mcp".to_string(),
        mcp_server_id: None,
        gateway_url: url::Url::parse("https://gw.example.com").ok(),
    }
}

fn issued(index: usize) -> ClientIdentity {
    ClientIdentity {
        client_id: format!("issued-client-{index}"),
        client_secret: None,
        token_endpoint_auth_method: "none".to_string(),
    }
}

#[tokio::test]
async fn a_full_registration_cache_evicts_one_entry_not_every_entry() {
    let capacity = 64usize;
    let cache = DynamicRegistrationCache::with_capacity(capacity as u64);
    for index in 0..=capacity {
        cache
            .insert(format!("tenant|client|issuer-{index}"), issued(index))
            .await;
    }
    cache.entries.run_pending_tasks().await;

    let mut survivors = 0usize;
    for index in 0..=capacity {
        if cache
            .get(&format!("tenant|client|issuer-{index}"))
            .await
            .is_some()
        {
            survivors += 1;
        }
    }

    assert!(
        survivors >= capacity - 1,
        "crossing the cache bound must evict a single entry, not force every configured \
         client to re-register: {survivors} of {} survived",
        capacity + 1
    );
}

#[test]
fn a_registration_is_cached_per_tenant_per_client_row_and_per_issuer() {
    let tenant = TenantId::new(uuid::Uuid::nil());
    let config = base(RegistrationMode::Dcr);
    assert_eq!(
        registration_cache_key(tenant, &config),
        format!("{tenant}|c1|https://mcp.example.com"),
    );

    let other_row = McpOauthClientConfig {
        id: "c2".to_string(),
        ..base(RegistrationMode::Dcr)
    };
    assert_ne!(
        registration_cache_key(tenant, &config),
        registration_cache_key(tenant, &other_row),
        "two client rows in one tenant must never share a registration"
    );

    let other_tenant = TenantId::new(uuid::Uuid::from_u128(1));
    assert_ne!(
        registration_cache_key(tenant, &config),
        registration_cache_key(other_tenant, &config),
        "a foreign tenant must never inherit a registration"
    );

    let other_issuer = McpOauthClientConfig {
        issuer: "https://other.example.com".to_string(),
        ..base(RegistrationMode::Dcr)
    };
    assert_ne!(
        registration_cache_key(tenant, &config),
        registration_cache_key(tenant, &other_issuer),
        "a re-pointed issuer must never reuse the old registration"
    );
}

#[test]
fn registration_mode_rejects_unknown_wire_values() {
    assert_eq!(
        RegistrationMode::from_wire("pre_registered"),
        Some(RegistrationMode::PreRegistered)
    );
    assert_eq!(RegistrationMode::from_wire("client_credentials"), None);
    assert_eq!(RegistrationMode::from_wire(""), None);
}

#[tokio::test]
async fn a_pre_registered_client_without_an_id_is_incomplete() {
    let config = base(RegistrationMode::PreRegistered);
    let result = resolve_client_identity(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        ClientIdentityRequest {
            tenant: TenantId::new(uuid::Uuid::new_v4()),
            config: &config,
            registration_endpoint: None,
            cimd_supported: false,
        },
    )
    .await;
    assert_eq!(result.unwrap_err(), IdentityError::Incomplete);
}

#[tokio::test]
async fn a_cimd_client_is_refused_when_the_server_does_not_support_it() {
    let mut config = base(RegistrationMode::Cimd);
    config.cimd_document_url = Some("https://gw.example.com/.well-known/mcp-client".to_string());
    let result = resolve_client_identity(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        ClientIdentityRequest {
            tenant: TenantId::new(uuid::Uuid::new_v4()),
            config: &config,
            registration_endpoint: None,
            cimd_supported: false,
        },
    )
    .await;
    assert_eq!(result.unwrap_err(), IdentityError::CimdUnsupported);
}

#[tokio::test]
async fn a_cimd_document_must_be_https() {
    let mut config = base(RegistrationMode::Cimd);
    config.cimd_document_url = Some("http://gw.example.com/.well-known/mcp-client".to_string());
    let result = resolve_client_identity(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        ClientIdentityRequest {
            tenant: TenantId::new(uuid::Uuid::new_v4()),
            config: &config,
            registration_endpoint: None,
            cimd_supported: true,
        },
    )
    .await;
    assert_eq!(result.unwrap_err(), IdentityError::CimdDocumentMissing);
}

#[tokio::test]
async fn a_dcr_client_with_no_registration_endpoint_is_refused() {
    let config = base(RegistrationMode::Dcr);
    let result = resolve_client_identity(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        ClientIdentityRequest {
            tenant: TenantId::new(uuid::Uuid::new_v4()),
            config: &config,
            registration_endpoint: None,
            cimd_supported: false,
        },
    )
    .await;
    assert_eq!(
        result.unwrap_err(),
        IdentityError::Registration(RegistrationError::NotOffered)
    );
}

#[tokio::test]
async fn a_pasted_client_id_wins_over_dynamic_registration() {
    let mut config = base(RegistrationMode::Dcr);
    config.client_id = "pasted".to_string();
    let identity = resolve_client_identity(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        ClientIdentityRequest {
            tenant: TenantId::new(uuid::Uuid::new_v4()),
            config: &config,
            registration_endpoint: Some("https://mcp.example.com/register"),
            cimd_supported: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(identity.client_id, "pasted");
}

#[test]
fn the_console_document_deserialises_into_a_usable_client_without_dropping_a_field() {
    let document = serde_json::json!({
        "data": [{
            "id": "11110000-0000-4000-8000-0000000000c1",
            "label": "Jira",
            "issuer": "https://mcp.atlassian.example/v1",
            "registrationMode": "pre_registered",
            "clientId": "pasted-client-id",
            "clientSecret": "cs-live-do-not-leak",
            "tokenEndpointAuthMethod": "client_secret_post",
            "cimdDocumentUrl": null,
            "redirectUri": "https://gw.example.com/mcp/oauth/callback",
            "defaultScopes": ["read:jira-work"],
            "supportsRefreshToken": true,
            "enabled": true,
            "serverUrl": "https://jira.example.invalid/mcp",
            "mcpServerId": "11110000-0000-4000-8000-0000000000b1"
        }]
    });

    let envelope: WireClientEnvelope =
        serde_json::from_value(document).expect("the console document must deserialise");
    let wire = envelope.into_single().expect("one client").expect("data");

    assert_eq!(wire.client_id, "pasted-client-id");
    assert_eq!(wire.token_endpoint_auth_method, "client_secret_post");
    assert_eq!(
        wire.redirect_uri,
        "https://gw.example.com/mcp/oauth/callback"
    );
    assert_eq!(wire.default_scopes, vec!["read:jira-work".to_string()]);
    assert!(wire.supports_refresh_token);
    assert!(wire.enabled);
    assert_eq!(wire.server_url, "https://jira.example.invalid/mcp");
    assert_eq!(
        wire.mcp_server_id.as_deref(),
        Some("11110000-0000-4000-8000-0000000000b1")
    );
    assert_eq!(
        RegistrationMode::from_wire(&wire.registration_mode),
        Some(RegistrationMode::PreRegistered)
    );
    assert_eq!(wire.client_secret.as_deref(), Some("cs-live-do-not-leak"));
}

#[test]
fn a_console_document_with_no_secret_still_yields_a_public_client() {
    let document = serde_json::json!({
        "data": [{
            "id": "c2",
            "label": "Notion",
            "issuer": "https://mcp.notion.example",
            "registrationMode": "cimd",
            "clientId": "https://gw.example.com/.well-known/mcp-client",
            "tokenEndpointAuthMethod": "none",
            "cimdDocumentUrl": "https://gw.example.com/.well-known/mcp-client",
            "redirectUri": "https://gw.example.com/mcp/oauth/callback",
            "defaultScopes": [],
            "supportsRefreshToken": false,
            "enabled": true,
            "serverUrl": "https://mcp.notion.example/mcp",
            "mcpServerId": "srv-notion"
        }]
    });

    let envelope: WireClientEnvelope =
        serde_json::from_value(document).expect("the console document must deserialise");
    let wire = envelope.into_single().expect("one client").expect("data");
    assert!(wire.client_secret.is_none());
    assert_eq!(
        RegistrationMode::from_wire(&wire.registration_mode),
        Some(RegistrationMode::Cimd)
    );
}

#[test]
fn an_empty_collection_is_a_missing_client_rather_than_a_parse_failure() {
    let envelope: WireClientEnvelope =
        serde_json::from_value(serde_json::json!({ "data": [] })).expect("deserialises");
    assert!(envelope.into_single().expect("at most one").is_none());
    assert!(
        serde_json::from_value::<WireClientEnvelope>(serde_json::json!({ "data": null })).is_err()
    );
}

#[test]
fn more_than_one_client_for_one_server_is_unreadable() {
    let client = serde_json::json!({
        "id": "c2",
        "label": "Notion",
        "issuer": "https://mcp.notion.example",
        "registrationMode": "cimd",
        "clientId": "https://gw.example.com/.well-known/mcp-client",
        "tokenEndpointAuthMethod": "none",
        "redirectUri": "https://gw.example.com/mcp/oauth/callback",
        "enabled": true,
        "serverUrl": "https://mcp.notion.example/mcp"
    });
    let envelope: WireClientEnvelope =
        serde_json::from_value(serde_json::json!({ "data": [client.clone(), client] }))
            .expect("deserialises");
    assert!(envelope.into_single().is_err());
}

#[test]
fn dynamic_registration_declares_an_application_type_matching_the_redirect_uri() {
    assert_eq!(
        application_type_for("https://gw.example.com/mcp/oauth/callback"),
        "web"
    );
    assert_eq!(
        application_type_for("http://localhost:3000/mcp/oauth/callback"),
        "native"
    );
    assert_eq!(
        application_type_for("http://127.0.0.1:3000/mcp/oauth/callback"),
        "native"
    );
    assert_eq!(application_type_for("not a url"), "web");
}

#[tokio::test]
async fn the_registration_request_declares_its_application_type_on_the_wire() {
    use std::sync::{Arc, Mutex};

    let captured: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));
    let sink = captured.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let router = axum::Router::new().route(
        "/register",
        axum::routing::post(move |body: axum::body::Bytes| {
            let sink = sink.clone();
            async move {
                if let Ok(mut guard) = sink.lock() {
                    *guard = serde_json::from_slice(&body).ok();
                }
                axum::Json(serde_json::json!({ "client_id": "issued-client" }))
            }
        }),
    );
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let identity = register_dynamic_client(
        &reqwest::Client::new(),
        &EgressGuard::allowing_private(),
        &format!("http://127.0.0.1:{port}/register"),
        "https://gw.example.com/mcp/oauth/callback",
        &[],
        "Example",
    )
    .await
    .expect("registration");
    task.abort();

    assert_eq!(identity.client_id, "issued-client");
    let body = captured
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .expect("the registration body must have been captured");
    assert_eq!(
        body.get("application_type").and_then(|v| v.as_str()),
        Some("web"),
        "omitting application_type defaults to \"web\" under OIDC only by \
         accident; a conforming client states it"
    );
}

#[tokio::test]
async fn a_registration_endpoint_on_a_private_address_is_refused() {
    let error = register_dynamic_client(
        &reqwest::Client::new(),
        &EgressGuard::public_only(),
        "http://127.0.0.1:9/register",
        "https://gw.example.com/mcp/oauth/callback",
        &[],
        "Example",
    )
    .await
    .unwrap_err();
    assert_eq!(error, RegistrationError::EgressRefused);
}

async fn directory_console(seen: Arc<std::sync::Mutex<Vec<String>>>) -> String {
    use axum::extract::RawQuery;
    let app = axum::Router::new().route(
        "/internal/v1/gateway/mcp-oauth-clients",
        axum::routing::get(
            move |RawQuery(query): RawQuery, headers: axum::http::HeaderMap| {
                let seen = seen.clone();
                async move {
                    let authorization = headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    if let Ok(mut calls) = seen.lock() {
                        calls.push(format!("{}|{authorization}", query.unwrap_or_default()));
                    }
                    axum::Json(serde_json::json!({ "data": [] }))
                }
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{address}")
}

#[tokio::test]
async fn the_directory_asks_the_console_with_no_tenant_on_the_wire() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let deployment = TenantId::new(uuid::Uuid::new_v4());
    let directory = HttpMcpOauthClientDirectory::new(
        reqwest::Client::new(),
        directory_console(seen.clone()).await,
        SecretString::from("gateway-to-console-token-0123456789".to_string()),
        deployment,
    );
    let found = directory
        .client_for_server(deployment, "jira")
        .await
        .expect("lookup");
    assert!(found.is_none());
    assert_eq!(
        seen.lock().expect("calls").clone(),
        vec!["serverName=jira|Bearer gateway-to-console-token-0123456789".to_string()]
    );
}

#[tokio::test]
async fn the_directory_refuses_a_foreign_tenant_without_calling_the_console() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let directory = HttpMcpOauthClientDirectory::new(
        reqwest::Client::new(),
        directory_console(seen.clone()).await,
        SecretString::from("gateway-to-console-token-0123456789".to_string()),
        TenantId::new(uuid::Uuid::new_v4()),
    );
    let result = directory
        .client_for_server(TenantId::new(uuid::Uuid::new_v4()), "jira")
        .await;
    assert!(matches!(result, Err(DirectoryError::Unavailable)));
    assert!(seen.lock().expect("calls").is_empty());
}

#[test]
fn a_registration_that_names_no_auth_method_follows_the_rfc_7591_default() {
    assert_eq!(
        registered_auth_method(None, true),
        super::super::client_auth::METHOD_CLIENT_SECRET_BASIC
    );
    assert_eq!(
        registered_auth_method(Some(String::from("  ")), true),
        super::super::client_auth::METHOD_CLIENT_SECRET_BASIC
    );
    assert_eq!(
        registered_auth_method(None, false),
        super::super::client_auth::METHOD_NONE
    );
    assert_eq!(
        registered_auth_method(Some(String::from("client_secret_post")), true),
        "client_secret_post"
    );
}

#[tokio::test]
async fn a_registration_that_issues_a_secret_without_a_method_authenticates_by_basic() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let router = axum::Router::new().route(
        "/register",
        axum::routing::post(|| async {
            axum::Json(serde_json::json!({
                "client_id": "issued-client",
                "client_secret": "issued-secret"
            }))
        }),
    );
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    let identity = register_dynamic_client(
        &reqwest::Client::new(),
        &EgressGuard::allowing_private(),
        &format!("http://127.0.0.1:{port}/register"),
        "https://gw.example.com/mcp/oauth/callback",
        &[],
        "Example",
    )
    .await
    .expect("registration");
    task.abort();
    assert_eq!(identity.token_endpoint_auth_method, "client_secret_basic");
}
