use super::*;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};

use crate::clock::SystemClock;
use crate::mcp_client::Inventory;

const LAUNCH_TOKEN: &str = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk";
const LAUNCH_URL: &str = "https://gateway.example.com/mcp/oauth/launch/0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d?lt=b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk";

const PENDING_INVENTORY: &[u8] = br#"{
    "generation": "gen-1",
    "policyVersion": "mcp-grant-v1",
    "governanceMode": "enforce",
    "servers": [
      { "serverName": "github", "gateRequirement": "none", "toolCount": 1, "generation": "gen-github" }
    ],
    "tools": [
      {
        "wireName": "github__search",
        "policyName": "github__search",
        "serverName": "github",
        "severity": "read",
        "definitionHash": "hash-search",
        "gateRequirement": "none",
        "function": { "name": "github__search", "description": "Search", "parameters": { "type": "object" } }
      }
    ],
    "serversPendingAuthorization": [
      { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
    ]
}"#;

fn pending_inventory() -> Inventory {
    crate::mcp_client::testing::parse(PENDING_INVENTORY, Arc::new(SystemClock))
        .expect("the fixture inventory parses")
}

fn far_future() -> String {
    crate::clock::iso8601_millis(crate::clock::now_ms() + 600_000)
}

fn success_body(launch_url: &str, expires_at: &str) -> String {
    json!({
        "data": {
            "authorizationId": "0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d",
            "server": "jira",
            "launchUrl": launch_url,
            "expiresAt": expires_at,
        }
    })
    .to_string()
}

struct StubGateway {
    base_url: String,
    requests: Arc<Mutex<Vec<Value>>>,
    task: tokio::task::JoinHandle<()>,
}

impl StubGateway {
    fn endpoint(&self) -> crate::gateway::Endpoint {
        crate::gateway::Endpoint {
            base_url: self.base_url.clone(),
            token: String::from("test-session-token"),
        }
    }

    fn requests(&self) -> Vec<Value> {
        self.requests
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn stop(self) {
        self.task.abort();
    }
}

async fn stub_gateway(
    status: StatusCode,
    error_code: Option<&'static str>,
    body: &str,
) -> StubGateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let requests: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let recorder = requests.clone();
    let payload = body.to_string();
    let router = axum::Router::new().route(
        "/api/v1/mcp-servers/:server/authorizations",
        axum::routing::post(
            move |axum::extract::Path(server): axum::extract::Path<String>,
                  headers: axum::http::HeaderMap,
                  received: axum::body::Bytes| {
                let recorder = recorder.clone();
                let payload = payload.clone();
                async move {
                    let authorization = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    if let Ok(mut guard) = recorder.lock() {
                        guard.push(json!({
                            "authorization": authorization,
                            "server": server,
                            "bodyBytes": received.len(),
                        }));
                    }
                    let mut response = (
                        status,
                        [(header::CONTENT_TYPE, "application/json")],
                        payload,
                    )
                        .into_response();
                    if let Some(code) = error_code
                        && let Ok(value) = HeaderValue::from_str(code)
                    {
                        response.headers_mut().insert(ERROR_CODE_HEADER, value);
                    }
                    response
                }
            },
        ),
    );
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    StubGateway {
        base_url: crate::gateway_device::fixture_url(address),
        requests,
        task,
    }
}

#[derive(Clone, Default)]
struct CapturedLog(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut guard) = self.0.lock() {
            guard.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl CapturedLog {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|guard| String::from_utf8_lossy(&guard).into_owned())
            .unwrap_or_default()
    }
}

#[tokio::test]
async fn a_pending_server_yields_a_launch_url() {
    let expires_at = far_future();
    let gateway = stub_gateway(StatusCode::OK, None, &success_body(LAUNCH_URL, &expires_at)).await;
    let client = reqwest::Client::new();

    let grant = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &pending_inventory(),
        "jira",
    )
    .await
    .expect("a pending server mints a launch url");

    assert_eq!(grant.launch_url, LAUNCH_URL);
    assert_eq!(grant.server_name, "jira");
    assert_eq!(grant.expires_at, expires_at);

    let recorded = gateway.requests();
    assert_eq!(recorded.len(), 1, "exactly one transaction is minted");
    assert_eq!(
        recorded[0]["server"],
        json!("jira"),
        "the server travels in the path"
    );
    assert_eq!(
        recorded[0]["bodyBytes"],
        json!(0),
        "the request has no body"
    );
    assert_eq!(
        recorded[0]["authorization"],
        json!("Bearer test-session-token"),
        "the launch is minted with the engine's existing gateway credential"
    );
    gateway.stop();
}

#[tokio::test]
async fn a_server_that_is_not_pending_is_refused_without_minting_anything() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, &far_future()),
    )
    .await;
    let client = reqwest::Client::new();

    let failure = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &pending_inventory(),
        "github",
    )
    .await
    .expect_err("an already authorised server has nothing to authorise");

    assert_eq!(failure, AuthorizationFailure::NotPending);
    assert_eq!(failure.code(), "mcp_server_not_pending");
    assert_eq!(failure.status(), StatusCode::CONFLICT);
    assert!(
        gateway.requests().is_empty(),
        "a transaction must never be minted for a server that is not pending"
    );
    gateway.stop();
}

#[tokio::test]
async fn an_unknown_server_is_refused_as_unknown_rather_than_as_authorised() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, &far_future()),
    )
    .await;
    let client = reqwest::Client::new();

    let failure = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &pending_inventory(),
        "confluence",
    )
    .await
    .expect_err("a server outside the inventory is not authorisable");

    assert_eq!(failure, AuthorizationFailure::UnknownServer);
    assert_eq!(failure.code(), "mcp_server_unknown");
    assert_eq!(failure.status(), StatusCode::NOT_FOUND);
    assert!(gateway.requests().is_empty());
    gateway.stop();
}

#[tokio::test]
async fn a_stale_inventory_refuses_rather_than_guessing_what_is_pending() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, &far_future()),
    )
    .await;
    let client = reqwest::Client::new();

    let failure = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &Inventory::empty(Arc::new(SystemClock)),
        "jira",
    )
    .await
    .expect_err("an inventory that was never loaded cannot say what is pending");

    assert_eq!(failure, AuthorizationFailure::PolicyStale);
    assert_eq!(failure.code(), "mcp_policy_stale");
    assert!(gateway.requests().is_empty());
    gateway.stop();
}

#[tokio::test]
async fn an_unreachable_gateway_is_distinguishable_from_a_refusal() {
    let client = reqwest::Client::new();
    let unreachable = crate::gateway::Endpoint {
        base_url: String::from("http://127.0.0.1:1"),
        token: String::from("test-session-token"),
    };

    let transport = begin_authorization(&client, Some(&unreachable), &pending_inventory(), "jira")
        .await
        .expect_err("a gateway that cannot be reached is a failure");
    assert_eq!(transport, AuthorizationFailure::GatewayUnreachable);
    assert_eq!(transport.code(), "mcp_gateway_unreachable");

    let unconfigured = begin_authorization(&client, None, &pending_inventory(), "jira")
        .await
        .expect_err("no configured gateway is the same dead end");
    assert_eq!(unconfigured, AuthorizationFailure::GatewayUnreachable);

    let gateway = stub_gateway(StatusCode::NOT_FOUND, None, "{}").await;
    let refusal = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &pending_inventory(),
        "jira",
    )
    .await
    .expect_err("a gateway that answers 404 has refused, not failed");
    assert_eq!(refusal, AuthorizationFailure::NotConfigured);
    assert_ne!(
        refusal.code(),
        transport.code(),
        "a refusal and an unreachable gateway are different problems"
    );
    gateway.stop();
}

#[tokio::test]
async fn each_gateway_refusal_maps_to_its_own_engine_code() {
    let client = reqwest::Client::new();
    for (status, error_code, expected) in [
        (
            StatusCode::BAD_REQUEST,
            None,
            AuthorizationFailure::Rejected,
        ),
        (
            StatusCode::UNAUTHORIZED,
            None,
            AuthorizationFailure::GatewayUnauthenticated,
        ),
        (
            StatusCode::UNAUTHORIZED,
            Some("mcp_authorization_required"),
            AuthorizationFailure::Rejected,
        ),
        (StatusCode::FORBIDDEN, None, AuthorizationFailure::Denied),
        (
            StatusCode::NOT_FOUND,
            None,
            AuthorizationFailure::NotConfigured,
        ),
        (
            StatusCode::TOO_MANY_REQUESTS,
            None,
            AuthorizationFailure::RateLimited,
        ),
        (
            StatusCode::BAD_GATEWAY,
            Some("mcp_server_unavailable"),
            AuthorizationFailure::ProviderUnavailable,
        ),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Some("service_unavailable"),
            AuthorizationFailure::GatewayBusy,
        ),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            None,
            AuthorizationFailure::Rejected,
        ),
    ] {
        let gateway = stub_gateway(status, error_code, "{}").await;
        let failure = begin_authorization(
            &client,
            Some(&gateway.endpoint()),
            &pending_inventory(),
            "jira",
        )
        .await
        .expect_err("a non-success answer is never a grant");
        assert_eq!(failure, expected, "{status} maps to its own outcome");
        gateway.stop();
    }
}

#[test]
fn every_failure_carries_its_own_code_and_a_message_that_names_no_url() {
    let all = [
        AuthorizationFailure::PolicyStale,
        AuthorizationFailure::UnknownServer,
        AuthorizationFailure::NotPending,
        AuthorizationFailure::GatewayUnreachable,
        AuthorizationFailure::GatewayUnauthenticated,
        AuthorizationFailure::NotConfigured,
        AuthorizationFailure::Denied,
        AuthorizationFailure::RateLimited,
        AuthorizationFailure::ProviderUnavailable,
        AuthorizationFailure::GatewayBusy,
        AuthorizationFailure::Rejected,
        AuthorizationFailure::Unusable,
        AuthorizationFailure::Expired,
    ];
    let codes: BTreeSet<&str> = all.iter().map(|failure| failure.code()).collect();
    assert_eq!(
        codes.len(),
        all.len(),
        "collapsing two outcomes onto one code loses the difference a developer acts on"
    );
    for failure in all {
        assert!(!failure.message().is_empty());
        assert!(!failure.message().contains("://"));
        assert!(failure.status().is_client_error() || failure.status().is_server_error());
    }
}

#[tokio::test]
async fn a_launch_that_has_already_expired_is_never_handed_to_the_client() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, "2020-01-01T00:00:00.000Z"),
    )
    .await;
    let client = reqwest::Client::new();

    let failure = begin_authorization(
        &client,
        Some(&gateway.endpoint()),
        &pending_inventory(),
        "jira",
    )
    .await
    .expect_err("an expired launch is not a usable link");

    assert_eq!(failure, AuthorizationFailure::Expired);
    assert_eq!(failure.code(), "mcp_authorization_expired");
    assert!(!failure.message().contains(LAUNCH_TOKEN));
    gateway.stop();
}

#[tokio::test]
async fn a_launch_url_the_client_cannot_open_is_refused_rather_than_returned() {
    let client = reqwest::Client::new();
    for candidate in [
        "",
        "   ",
        "javascript:alert(1)",
        "data:text/html,<script>",
        "ftp://gateway.example.com/launch",
        "gateway.example.com/mcp/oauth/launch/1",
        "https://gateway.example.com/mcp/oauth/launch/1?lt=a b",
        "https://gateway.example.com/mcp/oauth/launch/1?lt=a\nSet-Cookie: x",
    ] {
        let gateway = stub_gateway(
            StatusCode::OK,
            None,
            &success_body(candidate, &far_future()),
        )
        .await;
        let failure = begin_authorization(
            &client,
            Some(&gateway.endpoint()),
            &pending_inventory(),
            "jira",
        )
        .await
        .expect_err("a link the client cannot open is not a grant");
        assert_eq!(failure, AuthorizationFailure::Unusable, "{candidate:?}");
        gateway.stop();
    }
}

#[test]
fn a_plaintext_launch_url_requires_the_same_opted_in_loopback_origin() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind fixture");
    let base_url = crate::gateway_device::fixture_url(listener.local_addr().expect("address"));
    let local_url = format!("{base_url}/x?lt=a");
    assert_eq!(
        openable_launch_url(LAUNCH_URL, &base_url),
        Some(LAUNCH_URL.to_string())
    );
    assert_eq!(
        openable_launch_url(&local_url, &base_url),
        Some(local_url.clone())
    );
    assert_eq!(
        openable_launch_url("http://gateway.example.com/x?lt=a", &base_url),
        None
    );
    assert_eq!(
        openable_launch_url(&local_url, "https://gateway.example.com"),
        None
    );
}

#[tokio::test]
async fn a_gateway_answer_that_is_not_the_agreed_shape_is_refused_not_half_read() {
    let client = reqwest::Client::new();
    for body in [
        "{}",
        r#"{"authorizationId":"x","server":"jira","expiresAt":"2099-01-01T00:00:00.000Z"}"#,
        r#"{"launch_url":"https://gateway.example.com/x","expiresAt":"2099-01-01T00:00:00.000Z"}"#,
        "not json at all",
    ] {
        let gateway = stub_gateway(StatusCode::OK, None, body).await;
        let failure = begin_authorization(
            &client,
            Some(&gateway.endpoint()),
            &pending_inventory(),
            "jira",
        )
        .await
        .expect_err("a shape mismatch must be loud, not an empty launch url");
        assert_eq!(failure, AuthorizationFailure::Unusable, "{body}");
        gateway.stop();
    }
}

#[tokio::test]
async fn the_launch_url_reaches_the_response_and_nothing_else() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, &far_future()),
    )
    .await;
    let client = reqwest::Client::new();
    let inventory = pending_inventory();

    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    let grant = begin_authorization(&client, Some(&gateway.endpoint()), &inventory, "jira")
        .await
        .expect("the launch is minted");
    drop(guard);
    gateway.stop();

    let log = captured.text();
    assert!(
        !log.contains(LAUNCH_TOKEN) && !log.contains(LAUNCH_URL),
        "a launch url is a one-time bearer capability and belongs in no log line"
    );
    assert!(
        !format!("{grant:?}").contains(LAUNCH_TOKEN),
        "debug output must not carry the launch capability"
    );
    assert_eq!(grant.launch_url, LAUNCH_URL);

    let cached = crate::mcp_client::testing::served_json(&inventory).to_string();
    assert!(
        !cached.contains(LAUNCH_TOKEN) && !cached.contains("launchUrl"),
        "minting must leave no trace in the cached inventory"
    );
    assert!(
        !format!("{:?}", crate::mcp_client::snapshot()).contains(LAUNCH_TOKEN),
        "minting must leave no trace in the shared inventory cache"
    );
}

#[tokio::test]
async fn the_pending_inventory_entry_a_client_already_parses_is_unchanged() {
    let gateway = stub_gateway(
        StatusCode::OK,
        None,
        &success_body(LAUNCH_URL, &far_future()),
    )
    .await;
    let client = reqwest::Client::new();
    let inventory = pending_inventory();

    begin_authorization(&client, Some(&gateway.endpoint()), &inventory, "jira")
        .await
        .expect("the launch is minted");
    gateway.stop();

    let served = crate::mcp_client::testing::served_json(&inventory);
    let pending = served["serversPendingAuthorization"]
        .as_array()
        .expect("serversPendingAuthorization is an array");
    assert_eq!(pending.len(), 1);
    let keys: BTreeSet<String> = pending[0]
        .as_object()
        .expect("a pending entry is an object")
        .keys()
        .cloned()
        .collect();
    assert_eq!(
        keys,
        BTreeSet::from([
            String::from("serverName"),
            String::from("credentialMode"),
            String::from("reason"),
        ]),
        "a client that does not know this route must keep parsing the same entry"
    );
}

#[test]
fn a_refusal_reaches_the_client_as_a_status_a_code_and_fixed_text() {
    let response =
        crate::api_errors::ApiError::from(AuthorizationFailure::NotPending).into_response();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("mcp_server_not_pending")
    );
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store"),
        "an authorisation answer is never cacheable"
    );
}

#[test]
fn the_route_the_clients_will_call_is_the_one_the_engine_registers() {
    const OPERATION: &str = "startMcpServerAuthorization";
    let route = crate::route_catalog::ROUTES
        .iter()
        .find(|spec| spec.operation_id == OPERATION)
        .expect("the operation is catalogued");
    assert_eq!(route.path, "/api/v1/mcp-servers/:serverName/authorizations");
    assert!(include_str!("api_v1/routes/mod.rs").contains("crate::mcp_authorization::authorize"));
}

fn macro_statement(source: &str) -> &str {
    let Some(open) = source.find('(') else {
        return source;
    };
    let mut depth = 0usize;
    for (offset, character) in source[open..].char_indices() {
        match character {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return &source[..open + offset + 1];
                }
            }
            _ => {}
        }
    }
    source
}

#[test]
fn no_source_line_in_this_module_can_log_a_launch_url() {
    const SOURCE: &str = include_str!("mcp_authorization.rs");
    let production = SOURCE
        .split("#[cfg(test)]")
        .next()
        .expect("the production half of the module");
    let mut statements = 0;
    for (index, _) in production.match_indices("tracing::") {
        let statement = macro_statement(&production[index..]).to_ascii_lowercase();
        statements += 1;
        for forbidden in ["url", "token", "expires", "grant.launch"] {
            assert!(
                !statement.contains(forbidden),
                "a launch url is a one-time bearer capability: {statement:?} records {forbidden:?}"
            );
        }
    }
    assert_eq!(
        statements, 2,
        "both outcomes are logged, so the scan above is meaningful"
    );
    assert!(
        !production.contains("std::fs::write") && !production.contains("storage::"),
        "nothing on this path may persist a launch url"
    );
}

#[path = "mcp_authorization_shared_contract_tests.rs"]
mod shared_contract;
