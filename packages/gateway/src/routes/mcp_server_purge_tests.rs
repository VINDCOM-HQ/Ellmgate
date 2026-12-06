use super::*;
use crate::crypto::RootKek;
use crate::ids::UserId;
use crate::mcp_credentials::{McpIssuer, StubPerUserCredentials};
use crate::routes::mcp_oauth::client::{
    McpOauthClientConfig, RegistrationMode, StubClientDirectory,
};
use crate::routes::mcp_oauth::egress::EgressGuard;
use crate::routes::mcp_oauth::session::BrokerSessionCodec;
use crate::routes::mcp_oauth::test_support::{MockBehaviour, spawn_mock_provider};
use crate::routes::mcp_oauth::transaction::InMemoryTransactionStore;
use crate::routes::mcp_oauth::vault::RecordingVault;
use crate::routes::mcp_oauth::{McpOauthBroker, broker_http_client};
use axum::http::StatusCode;
use url::Url;
use uuid::Uuid;

const SERVER_ID: &str = "11110000-0000-4000-8000-0000000000b1";
const SERVER_NAME: &str = "github";
const ACCESS: &str = "gho_liveaccesstokenmaterial";
const REFRESH: &str = "rt_liverefreshmaterial";

fn tenant() -> TenantId {
    TenantId::new(Uuid::new_v4())
}

fn server() -> McpServerId {
    McpServerId::parse(SERVER_ID).expect("server id")
}

fn kek() -> Arc<RootKek> {
    Arc::new(
        RootKek::from_secret(&SecretString::from("v".repeat(32).to_string())).expect("root kek"),
    )
}

fn credential(access: Option<&str>, refresh: Option<&str>) -> McpRevocableCredential {
    credential_issued_by("https://auth.example.com", access, refresh)
}

fn credential_issued_by(
    issuer: &str,
    access: Option<&str>,
    refresh: Option<&str>,
) -> McpRevocableCredential {
    McpRevocableCredential {
        user: UserId::new(Uuid::new_v4()),
        issuer: Some(McpIssuer::canonicalise(issuer).expect("issuer")),
        access_token: access.map(SecretString::from),
        refresh_token: refresh.map(SecretString::from),
    }
}

fn client_config(base: &Url) -> McpOauthClientConfig {
    let origin = base.origin().ascii_serialization();
    McpOauthClientConfig {
        id: "client-1".to_string(),
        label: "GitHub".to_string(),
        issuer: origin.clone(),
        registration_mode: RegistrationMode::PreRegistered,
        client_id: "Iv1.abc".to_string(),
        client_secret: None,
        token_endpoint_auth_method: "none".to_string(),
        cimd_document_url: None,
        redirect_uri: "https://gateway.example.com/mcp/oauth/callback".to_string(),
        default_scopes: vec!["repo".to_string()],
        supports_refresh_token: true,
        enabled: true,
        server_url: format!("{origin}/mcp"),
        mcp_server_id: Some(SERVER_ID.to_string()),
        gateway_url: Url::parse("https://gateway.example.com").ok(),
    }
}

fn broker_with(
    tenant: TenantId,
    directory: Arc<dyn crate::routes::mcp_oauth::client::McpOauthClientDirectory>,
) -> McpOauthBroker {
    let _ = tenant;
    McpOauthBroker {
        http: broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory,
        sessions: BrokerSessionCodec::new(kek()),
    }
}

fn broker_without_directory(tenant: TenantId) -> McpOauthBroker {
    broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            "a-server-that-is-not-this-one",
            client_config(&Url::parse("https://auth.example.com").expect("url")),
        )),
    )
}

#[tokio::test]
async fn the_purge_deletes_every_principal_s_credential_for_that_server() {
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(
        tenant,
        SERVER_ID,
        vec![
            credential(Some(ACCESS), Some(REFRESH)),
            credential(Some(ACCESS), None),
        ],
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker_without_directory(tenant),
        tenant,
        &server(),
        None,
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(payload.credentials_purged, 2);
    assert_eq!(payload.principals_affected, 2);
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 0);
}

#[tokio::test]
async fn a_second_purge_of_the_same_server_succeeds_and_reports_nothing_left() {
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    let broker = broker_without_directory(tenant);

    let first = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        None,
        "admin@example.test",
    )
    .await
    .expect("first purge");
    let second = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        None,
        "admin@example.test",
    )
    .await
    .expect("a retried purge must succeed, not error");

    assert_eq!(first.credentials_purged, 1);
    assert_eq!(second.credentials_purged, 0);
    assert_eq!(second.principals_affected, 0);
}

#[tokio::test]
async fn a_purge_never_reaches_another_tenant_s_credentials() {
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    let foreign = TenantId::new(Uuid::new_v4());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    vault.seed_server_credentials(foreign, SERVER_ID, vec![credential(Some(ACCESS), None)]);

    purge_server_credentials_for(
        &vault,
        &broker_without_directory(tenant),
        tenant,
        &server(),
        None,
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 0);
    assert_eq!(
        vault.stored_server_credentials(foreign, SERVER_ID),
        1,
        "a foreign tenant's credential must survive this tenant's purge"
    );
}

#[tokio::test]
async fn every_stored_token_is_revoked_upstream_before_the_rows_are_dropped() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(
        tenant,
        SERVER_ID,
        vec![credential_issued_by(
            &provider.base.origin().ascii_serialization(),
            Some(ACCESS),
            Some(REFRESH),
        )],
    );
    let broker = broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            SERVER_NAME,
            client_config(&provider.base),
        )),
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(
        payload.upstream_revocation.outcome,
        UpstreamRevocationOutcome::Succeeded
    );
    assert_eq!(payload.upstream_revocation.tokens_revoked, 2);
    assert_eq!(payload.credentials_purged, 1);

    let forms = provider.revocation_request_forms();
    assert_eq!(forms.len(), 2);
    assert_eq!(
        forms[0]
            .iter()
            .find(|(key, _)| key == "token_type_hint")
            .map(|(_, value)| value.as_str()),
        Some(TOKEN_TYPE_HINT_REFRESH),
        "the refresh token is revoked first, because it is the one that outlives the access token"
    );
}

#[tokio::test]
async fn an_upstream_refusal_never_stops_the_local_rows_being_deleted() {
    let provider = spawn_mock_provider(MockBehaviour {
        revocation_status: Some(500),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(
        tenant,
        SERVER_ID,
        vec![credential_issued_by(
            &provider.base.origin().ascii_serialization(),
            Some(ACCESS),
            Some(REFRESH),
        )],
    );
    let broker = broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            SERVER_NAME,
            client_config(&provider.base),
        )),
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(
        payload.upstream_revocation.outcome,
        UpstreamRevocationOutcome::Failed
    );
    assert_eq!(payload.upstream_revocation.tokens_failed, 2);
    assert_eq!(
        payload.credentials_purged, 1,
        "a token the gateway cannot reach is exactly the one it must stop storing"
    );
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 0);
}

#[tokio::test]
async fn a_token_from_an_issuer_no_longer_configured_is_never_presented_for_revocation() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(
        tenant,
        SERVER_ID,
        vec![credential_issued_by(
            "https://auth.previous.example.com",
            Some(ACCESS),
            Some(REFRESH),
        )],
    );
    let broker = broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            SERVER_NAME,
            client_config(&provider.base),
        )),
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert!(
        provider.revocation_request_forms().is_empty(),
        "a token is only ever presented to the authorisation server that issued it"
    );
    assert_eq!(
        payload.upstream_revocation.outcome,
        UpstreamRevocationOutcome::Failed
    );
    assert_eq!(payload.upstream_revocation.tokens_failed, 2);
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 0);
}

#[tokio::test]
async fn an_unresolvable_oauth_client_is_reported_rather_than_swallowed() {
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);

    let payload = purge_server_credentials_for(
        &vault,
        &broker_without_directory(tenant),
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(
        payload.upstream_revocation.outcome,
        UpstreamRevocationOutcome::NotAttempted
    );
    assert_eq!(
        payload.upstream_revocation.reason,
        Some(UpstreamRevocationReason::ClientUnavailable)
    );
    assert_eq!(payload.credentials_purged, 1);
}

#[tokio::test]
async fn a_server_that_advertises_no_revocation_endpoint_is_named_as_such() {
    let provider = spawn_mock_provider(MockBehaviour {
        revocation_endpoint_absent: true,
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    let broker = broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            SERVER_NAME,
            client_config(&provider.base),
        )),
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(
        payload.upstream_revocation.reason,
        Some(UpstreamRevocationReason::NoRevocationEndpoint)
    );
    assert_eq!(payload.credentials_purged, 1);
}

#[tokio::test]
async fn a_purge_of_a_server_nothing_was_stored_for_attempts_no_upstream_call() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    let broker = broker_with(
        tenant,
        Arc::new(StubClientDirectory::new(
            tenant,
            SERVER_NAME,
            client_config(&provider.base),
        )),
    );

    let payload = purge_server_credentials_for(
        &vault,
        &broker,
        tenant,
        &server(),
        Some(SERVER_NAME),
        "admin@example.test",
    )
    .await
    .expect("purge");

    assert_eq!(
        payload.upstream_revocation.reason,
        Some(UpstreamRevocationReason::NoStoredCredentials)
    );
    assert!(provider.revocation_request_forms().is_empty());
}

#[tokio::test]
async fn a_vault_that_cannot_answer_refuses_the_purge_rather_than_reporting_success() {
    let vault = StubPerUserCredentials::new();
    let tenant = tenant();
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    vault.fail_purge_with("vault unavailable");

    let error = purge_server_credentials_for(
        &vault,
        &broker_without_directory(tenant),
        tenant,
        &server(),
        None,
        "admin@example.test",
    )
    .await
    .expect_err("a vault failure must surface");

    assert_eq!(
        error.into_response().status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
    assert!(vault.purged_servers().is_empty());
}

#[derive(Clone)]
struct PurgeRouteState {
    service_token: ConsoleToGatewayToken,
    deployment_tenant: DeploymentTenant,
    vault: Arc<dyn McpPerUserCredentials>,
    broker: Arc<McpOauthBroker>,
}

impl axum::extract::FromRef<PurgeRouteState> for ConsoleToGatewayToken {
    fn from_ref(state: &PurgeRouteState) -> Self {
        state.service_token.clone()
    }
}

impl axum::extract::FromRef<PurgeRouteState> for DeploymentTenant {
    fn from_ref(state: &PurgeRouteState) -> Self {
        state.deployment_tenant
    }
}

impl axum::extract::FromRef<PurgeRouteState> for Arc<dyn McpPerUserCredentials> {
    fn from_ref(state: &PurgeRouteState) -> Self {
        state.vault.clone()
    }
}

impl axum::extract::FromRef<PurgeRouteState> for Arc<McpOauthBroker> {
    fn from_ref(state: &PurgeRouteState) -> Self {
        state.broker.clone()
    }
}

const SERVICE_TOKEN: &str = "svc-token-0123456789abcdef0123456789abcdef";

fn purge_route_app(tenant: TenantId, vault: Arc<StubPerUserCredentials>) -> axum::Router {
    axum::Router::new()
        .route(
            crate::routes::console_internal::MCP_CREDENTIAL_PURGES_PATH,
            axum::routing::post(purge_server_credentials),
        )
        .with_state(PurgeRouteState {
            service_token: ConsoleToGatewayToken(SecretString::from(SERVICE_TOKEN)),
            deployment_tenant: DeploymentTenant(tenant),
            vault,
            broker: Arc::new(broker_without_directory(tenant)),
        })
}

fn purge_path(mcp_server_id: &str) -> String {
    crate::routes::console_internal::MCP_CREDENTIAL_PURGES_PATH
        .replace("{mcpServerId}", mcp_server_id)
}

#[tokio::test]
async fn the_route_refuses_a_body_field_outside_the_contract() {
    use tower::ServiceExt;

    let tenant = tenant();
    let vault = Arc::new(StubPerUserCredentials::new());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    let response = purge_route_app(tenant, vault.clone())
        .oneshot(purge_request(
            SERVER_ID,
            Some(SERVICE_TOKEN),
            serde_json::json!({ "serverName": "jira", "tenantId": "11111111-1111-4111-8111-111111111111" }),
        ))
        .await
        .expect("response");
    assert!(response.status().is_client_error());
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 1);
}

fn purge_request(
    mcp_server_id: &str,
    token: Option<&str>,
    body: serde_json::Value,
) -> axum::http::Request<axum::body::Body> {
    let mut builder = axum::http::Request::builder()
        .method("POST")
        .uri(purge_path(mcp_server_id))
        .header("content-type", "application/json");
    if let Some(token) = token {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    builder
        .body(axum::body::Body::from(body.to_string()))
        .expect("request")
}

#[tokio::test]
async fn the_route_refuses_the_retired_custom_service_header() {
    use tower::ServiceExt;

    let tenant = tenant();
    let vault = Arc::new(StubPerUserCredentials::new());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    let request = axum::http::Request::builder()
        .method("POST")
        .uri(purge_path(SERVER_ID))
        .header("content-type", "application/json")
        .header(concat!("x-gateway-", "service-token"), SERVICE_TOKEN)
        .body(axum::body::Body::from("{}"))
        .expect("request");
    let response = purge_route_app(tenant, vault.clone())
        .oneshot(request)
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 1);
}

#[tokio::test]
async fn the_route_refuses_a_missing_or_wrong_service_token_before_touching_the_vault() {
    use tower::ServiceExt;

    let tenant = tenant();
    for token in [None, Some("wrong-token"), Some("")] {
        let vault = Arc::new(StubPerUserCredentials::new());
        vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
        let response = purge_route_app(tenant, vault.clone())
            .oneshot(purge_request(SERVER_ID, token, serde_json::json!({})))
            .await
            .expect("response");

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{token:?}");
        assert!(vault.purged_servers().is_empty(), "{token:?}");
        assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 1);
    }
}

#[tokio::test]
async fn the_route_purges_once_authenticated_and_is_safe_to_retry() {
    use tower::ServiceExt;

    let tenant = tenant();
    let vault = Arc::new(StubPerUserCredentials::new());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);

    let first = purge_route_app(tenant, vault.clone())
        .oneshot(purge_request(
            SERVER_ID,
            Some(SERVICE_TOKEN),
            serde_json::json!({ "actor": "admin@example.test" }),
        ))
        .await
        .expect("response");
    assert_eq!(first.status(), StatusCode::OK);

    let second = purge_route_app(tenant, vault.clone())
        .oneshot(purge_request(
            SERVER_ID,
            Some(SERVICE_TOKEN),
            serde_json::json!({}),
        ))
        .await
        .expect("response");
    assert_eq!(second.status(), StatusCode::OK);

    let body = axum::body::to_bytes(second.into_body(), usize::MAX)
        .await
        .expect("body");
    let reply: serde_json::Value = serde_json::from_slice(&body).expect("json");
    let payload = &reply["data"];
    assert_eq!(payload["credentialsPurged"], serde_json::json!(0));
    assert_eq!(payload["mcpServerId"], serde_json::json!(SERVER_ID));
}

#[tokio::test]
async fn the_route_refuses_a_malformed_server_id_or_body_before_touching_the_vault() {
    use tower::ServiceExt;

    let tenant = tenant();
    let cases: Vec<(&str, serde_json::Value)> = vec![
        ("srv%20jira", serde_json::json!({})),
        ("srv%00jira", serde_json::json!({})),
        (SERVER_ID, serde_json::json!({ "serverName": "../../etc" })),
        (SERVER_ID, serde_json::json!({ "serverName": "git hub" })),
        (SERVER_ID, serde_json::json!({ "actor": "a".repeat(257) })),
    ];

    for (mcp_server_id, body) in cases {
        let vault = Arc::new(StubPerUserCredentials::new());
        vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
        let response = purge_route_app(tenant, vault.clone())
            .oneshot(purge_request(
                mcp_server_id,
                Some(SERVICE_TOKEN),
                body.clone(),
            ))
            .await
            .expect("response");

        assert_eq!(
            response.status(),
            StatusCode::BAD_REQUEST,
            "{mcp_server_id} {body}"
        );
        assert!(vault.purged_servers().is_empty());
        assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 1);
    }
}

#[tokio::test]
async fn a_traversal_shaped_server_id_is_data_and_never_a_path() {
    use tower::ServiceExt;

    let tenant = tenant();
    let vault = Arc::new(StubPerUserCredentials::new());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);

    let response = purge_route_app(tenant, vault.clone())
        .oneshot(purge_request(
            "%2e%2e",
            Some(SERVICE_TOKEN),
            serde_json::json!({}),
        ))
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let reply: serde_json::Value = serde_json::from_slice(&body).expect("json");
    let payload = &reply["data"];
    assert_eq!(payload["mcpServerId"], serde_json::json!(".."));
    assert_eq!(payload["credentialsPurged"], serde_json::json!(0));
    assert_eq!(
        vault.stored_server_credentials(tenant, SERVER_ID),
        1,
        "an id the vault does not hold purges nothing and reaches no neighbouring row"
    );
}

#[tokio::test]
async fn the_route_purges_only_the_deployment_tenant_it_serves() {
    use tower::ServiceExt;

    let tenant = tenant();
    let foreign = TenantId::new(Uuid::new_v4());
    let vault = Arc::new(StubPerUserCredentials::new());
    vault.seed_server_credentials(tenant, SERVER_ID, vec![credential(Some(ACCESS), None)]);
    vault.seed_server_credentials(foreign, SERVER_ID, vec![credential(Some(ACCESS), None)]);

    let response = purge_route_app(tenant, vault.clone())
        .oneshot(purge_request(
            SERVER_ID,
            Some(SERVICE_TOKEN),
            serde_json::json!({}),
        ))
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(vault.stored_server_credentials(tenant, SERVER_ID), 0);
    assert_eq!(
        vault.stored_server_credentials(foreign, SERVER_ID),
        1,
        "the purge is keyed by the deployment tenant and reaches no other"
    );
    assert_eq!(
        vault.purged_servers(),
        vec![(tenant, SERVER_ID.to_string())]
    );
}

#[test]
fn a_malformed_mcp_server_id_is_a_400() {
    for raw in [
        "",
        "   ",
        "srv jira",
        "srv\0jira",
        "srv\njira",
        &"a".repeat(257),
    ] {
        let error = requested_server_id(raw).expect_err("must be refused");
        assert_eq!(error.into_response().status(), StatusCode::BAD_REQUEST);
    }
    assert!(requested_server_id(SERVER_ID).is_ok());
}

#[test]
fn a_malformed_server_name_is_a_400_and_an_absent_one_is_not() {
    for raw in [
        "",
        "  ",
        "../../etc/passwd",
        "gith\u{0000}ub",
        "git hub",
        &"a".repeat(201),
    ] {
        let error = requested_server_name(Some(raw.to_string())).expect_err("must be refused");
        assert_eq!(error.into_response().status(), StatusCode::BAD_REQUEST);
    }
    assert_eq!(requested_server_name(None).expect("absent"), None);
    assert_eq!(
        requested_server_name(Some(" github ".to_string())).expect("trimmed"),
        Some(SERVER_NAME.to_string())
    );
}

#[test]
fn an_oversized_actor_is_a_400_and_an_absent_one_falls_back_to_the_console() {
    let error = requested_actor(Some("a".repeat(MAX_ACTOR_LEN + 1))).expect_err("too long");
    assert_eq!(error.into_response().status(), StatusCode::BAD_REQUEST);
    assert_eq!(requested_actor(None).expect("default"), DEFAULT_ACTOR);
    assert_eq!(
        requested_actor(Some("   ".to_string())).expect("blank"),
        DEFAULT_ACTOR
    );
}

#[test]
fn the_payload_names_what_happened_without_carrying_token_material() {
    let payload = PurgeServerCredentialsPayload {
        mcp_server_id: server(),
        credentials_purged: 2,
        principals_affected: 2,
        upstream_revocation: UpstreamRevocationReport::counted(3, 1),
    };
    let rendered = serde_json::to_string(&payload).expect("serialises");
    assert!(rendered.contains("\"credentialsPurged\":2"));
    assert!(rendered.contains("\"principalsAffected\":2"));
    assert!(rendered.contains("\"upstreamRevocation\""));
    assert!(rendered.contains("\"outcome\":\"failed\""));
    assert!(!rendered.contains(ACCESS) && !rendered.contains(REFRESH));
}
