use super::*;
use axum::Router;
use axum::http::HeaderMap;
use axum::routing::get;
use std::sync::Mutex;

const ADVISOR_PATH: &str = "/internal/v1/gateway/advisor-config";
const TENANT: &str = "5c7a1e90-3b42-4d16-8f95-7ae0c2d41b68";
const PRINCIPAL: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
const ROLE_ID: &str = "a1111111-1111-4111-8111-111111111111";
const BEARER: &str = "Bearer service-token";

type Seen = Arc<Mutex<Vec<HeaderMap>>>;

fn permissive_body() -> serde_json::Value {
    serde_json::json!({ "data": {
        "enabled": true,
        "sensitivity": "permissive",
        "checkCategories": ["destructive_ops"],
        "safeCommandCategories": [],
        "model": null,
        "maxTokens": 200,
        "highRiskTools": []
    }})
}

async fn console(seen: Seen, status: u16, body: serde_json::Value) -> String {
    let router = Router::new().route(
        ADVISOR_PATH,
        get(move |headers: HeaderMap| {
            let seen = seen.clone();
            let body = body.clone();
            async move {
                seen.lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push(headers);
                (
                    axum::http::StatusCode::from_u16(status).unwrap_or_default(),
                    axum::Json(body),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    format!("http://{address}{ADVISOR_PATH}")
}

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::parse_str(TENANT).expect("tenant"))
}

fn principal() -> UserId {
    UserId::new(uuid::Uuid::parse_str(PRINCIPAL).expect("principal"))
}

fn integration_caller() -> AuthContext {
    AuthContext::integration(
        AuthedUser::from_integration(tenant(), principal(), "ci-runner".to_string()),
        ValidatedIntegrationKey {
            key_id: uuid::Uuid::nil(),
            tenant_id: TENANT.to_string(),
            acting_user_id: PRINCIPAL.to_string(),
            agent_registration_id: None,
            role_ids: Arc::from([uuid::Uuid::parse_str(ROLE_ID).expect("role")]),
            label: "ci-runner".to_string(),
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: None,
            ip_allowlist: Arc::from([]),
            mcp_server_names: Arc::from([]),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: true,
        },
    )
}

fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn only_request(seen: &Seen) -> HeaderMap {
    let requests = seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert_eq!(requests.len(), 1);
    requests[0].clone()
}

#[tokio::test]
async fn the_advisor_config_is_asked_for_the_signed_in_caller_so_their_roles_apply() {
    let seen: Seen = Arc::default();
    let url = console(seen.clone(), 200, permissive_body()).await;
    let caller = AuthContext::for_test(tenant(), principal());

    let config = fetch_advisor_config(&reqwest::Client::new(), &url, BEARER, &caller)
        .await
        .expect("config");

    assert_eq!(config.sensitivity, "permissive");
    let headers = only_request(&seen);
    assert_eq!(
        header(&headers, "x-user-subject").as_deref(),
        Some(PRINCIPAL)
    );
    assert!(headers.contains_key("x-user-groups"));
    assert_eq!(header(&headers, "authorization").as_deref(), Some(BEARER));
}

#[tokio::test]
async fn an_integration_key_caller_sends_its_acting_roles() {
    let seen: Seen = Arc::default();
    let url = console(seen.clone(), 200, permissive_body()).await;

    fetch_advisor_config(&reqwest::Client::new(), &url, BEARER, &integration_caller())
        .await
        .expect("config");

    let headers = only_request(&seen);
    assert_eq!(
        header(&headers, "x-ellmgate-acting-role-ids").as_deref(),
        Some(ROLE_ID)
    );
    assert_eq!(
        header(&headers, "x-user-subject").as_deref(),
        Some(PRINCIPAL)
    );
}

#[tokio::test]
async fn a_refused_or_unreadable_advisor_config_is_an_outage() {
    let refused = console(Arc::default(), 503, serde_json::json!({})).await;
    let caller = AuthContext::for_test(tenant(), principal());
    assert!(matches!(
        fetch_advisor_config(&reqwest::Client::new(), &refused, BEARER, &caller).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    let garbled = console(
        Arc::default(),
        200,
        serde_json::json!({ "data": { "nope": 1 } }),
    )
    .await;
    assert!(
        fetch_advisor_config(&reqwest::Client::new(), &garbled, BEARER, &caller)
            .await
            .is_err()
    );
}
