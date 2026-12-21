use super::*;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use crate::api_errors::ERROR_CODE_HEADER;
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};

use crate::clock::SystemClock;
use crate::mcp_client::Inventory;

const SERVER_ID: &str = "6b2a5b6e-4b7e-4e2a-9e1f-2c3d4e5f6a7b";

const INVENTORY: &[u8] = br#"{
    "generation": "gen-1",
    "policyVersion": "mcp-grant-v1",
    "governanceMode": "enforce",
    "servers": [
      { "serverName": "jira", "gateRequirement": "none", "toolCount": 1, "generation": "gen-jira" }
    ],
    "tools": [
      {
        "wireName": "jira__search",
        "policyName": "jira__search",
        "serverName": "jira",
        "severity": "read",
        "definitionHash": "hash-search",
        "gateRequirement": "none",
        "function": { "name": "jira__search", "description": "Search", "parameters": { "type": "object" } }
      }
    ],
    "serversPendingAuthorization": [
      { "serverName": "confluence", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
    ]
}"#;

fn inventory() -> Inventory {
    crate::mcp_client::testing::parse(INVENTORY, Arc::new(SystemClock))
        .expect("the fixture inventory parses")
}

fn config() -> Value {
    json!({
        "mcp": {
            "jira": { "type": "remote", "url": "https://mcp.example.com/mcp", "mcpServerId": SERVER_ID },
            "confluence": { "type": "remote", "url": "https://wiki.example.com/mcp", "mcpServerId": "srv-confluence" }
        }
    })
}

fn credential_status(mcp_server_id: &str, purpose: &str) -> Value {
    json!({
        "mcpServerId": mcp_server_id,
        "purpose": purpose,
        "audience": "https://mcp.example.com/mcp",
        "issuer": null,
        "audienceBinding": "gateway_only",
        "state": "active",
        "tokenType": "bearer",
        "scope": null,
        "accessTokenExpiresAt": null,
        "refreshable": false,
        "rotationGeneration": 0,
        "connectedAt": "2026-10-01T00:00:00Z",
        "updatedAt": "2026-10-01T00:00:00Z",
        "revokedAt": null
    })
}

fn success_body(stored: usize) -> String {
    let connection = credential_status(SERVER_ID, "mcp_access");
    let other_purpose = credential_status(SERVER_ID, "other");
    let other_server = credential_status("srv-confluence", "mcp_access");
    let connections: Vec<Value> = std::iter::repeat_n(connection, stored)
        .chain([other_purpose, other_server])
        .collect();
    json!({ "data": connections }).to_string()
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

async fn stub_gateway(status: StatusCode, body: &str) -> StubGateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let requests: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let recorder = requests.clone();
    let listing_recorder = requests.clone();
    let payload = body.to_string();
    let router = axum::Router::new()
        .route(
            "/api/v1/mcp-credentials",
            axum::routing::get(move || {
                let recorder = listing_recorder.clone();
                let payload = payload.clone();
                async move {
                    if let Ok(mut guard) = recorder.lock() {
                        guard.push(json!({ "method": "GET" }));
                    }
                    (
                        status,
                        [(header::CONTENT_TYPE, "application/json")],
                        payload,
                    )
                        .into_response()
                }
            }),
        )
        .route(
            "/api/v1/mcp-servers/:id/credential",
            axum::routing::delete(
                move |axum::extract::Path(id): axum::extract::Path<String>,
                      headers: axum::http::HeaderMap| {
                    let recorder = recorder.clone();
                    async move {
                        let authorization = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|value| value.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
                        if let Ok(mut guard) = recorder.lock() {
                            guard.push(json!({
                                "method": "DELETE",
                                "authorization": authorization,
                                "id": id
                            }));
                        }
                        StatusCode::NO_CONTENT.into_response()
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
async fn revoking_calls_the_gateway_on_the_console_id_and_reports_what_it_revoked() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(1)).await;
    let client = reqwest::Client::new();

    let outcome = revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &inventory(),
        &config(),
        "jira",
    )
    .await
    .expect("a known server with a console id revokes");

    assert_eq!(outcome.server_name, "jira");
    assert_eq!(outcome.credentials_revoked, 1);

    let recorded: Vec<Value> = gateway
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "DELETE")
        .collect();
    assert_eq!(recorded.len(), 1, "exactly one revocation is sent");
    assert_eq!(
        recorded[0]["id"],
        json!(SERVER_ID),
        "the gateway keys revocation on the console's mcp server id, never on the display name"
    );
    assert_eq!(
        recorded[0]["authorization"],
        json!("Bearer test-session-token"),
        "the revocation carries the engine's existing gateway credential"
    );
    gateway.stop();
}

#[tokio::test]
async fn a_server_with_no_stored_credential_is_reported_honestly_rather_than_as_a_revocation() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(0)).await;
    let client = reqwest::Client::new();

    let outcome = revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &inventory(),
        &config(),
        "jira",
    )
    .await
    .expect("a vault with nothing stored is not an error");

    assert_eq!(
        outcome.credentials_revoked, 0,
        "zero revoked credentials must stay distinguishable from a real revocation"
    );
    assert_ne!(
        outcome.credentials_revoked, 1,
        "a vault that held nothing must never be reported as a revocation"
    );
    gateway.stop();
}

#[tokio::test]
async fn a_server_the_inventory_does_not_know_is_refused_without_a_gateway_call() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(1)).await;
    let client = reqwest::Client::new();

    for name in ["salesforce", "", "   "] {
        let failure = revoke_credential(
            &client,
            Some(&gateway.endpoint()),
            &inventory(),
            &config(),
            name,
        )
        .await
        .expect_err("a server outside the inventory is not revocable");
        assert_eq!(failure, RevocationFailure::UnknownServer, "{name:?}");
    }
    assert!(
        gateway.requests().is_empty(),
        "nothing may be revoked for a name the inventory cannot confirm"
    );
    gateway.stop();
}

#[tokio::test]
async fn a_server_name_that_cannot_be_resolved_to_a_console_id_is_refused_without_a_call() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(1)).await;
    let client = reqwest::Client::new();

    for configuration in [
        json!({}),
        json!({ "mcp": {} }),
        json!({ "mcp": { "jira": { "type": "remote" } } }),
        json!({ "mcp": { "jira": { "mcpServerId": Value::Null } } }),
        json!({ "mcp": { "jira": { "mcpServerId": "" } } }),
        json!({ "mcp": { "jira": { "mcpServerId": "   " } } }),
        json!({ "mcp": { "jira": { "mcpServerId": "has a space" } } }),
        json!({ "mcp": { "jira": { "mcpServerId": "srv\u{0}jira" } } }),
        json!({ "mcp": { "jira": { "mcpServerId": "a".repeat(257) } } }),
        json!({ "mcp": { "jira": { "mcpServerId": 7 } } }),
    ] {
        let failure = revoke_credential(
            &client,
            Some(&gateway.endpoint()),
            &inventory(),
            &configuration,
            "jira",
        )
        .await
        .expect_err("an unresolvable server id is refused, never guessed");
        assert_eq!(
            failure,
            RevocationFailure::ServerUnidentified,
            "{configuration}"
        );
    }
    assert!(
        gateway.requests().is_empty(),
        "an unresolvable id must never reach the gateway"
    );
    gateway.stop();
}

#[test]
fn the_server_id_is_resolved_from_the_governed_configuration_not_from_the_caller() {
    assert_eq!(
        resolve_mcp_server_id(&config(), "jira").as_deref(),
        Some(SERVER_ID)
    );
    assert_eq!(resolve_mcp_server_id(&config(), "salesforce"), None);
    assert_eq!(
        resolve_mcp_server_id(&config(), SERVER_ID),
        None,
        "a caller who names an id rather than a server is not resolving anything"
    );
}

#[tokio::test]
async fn a_stale_inventory_refuses_rather_than_revoking_against_a_guess() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(1)).await;
    let client = reqwest::Client::new();

    let failure = revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &Inventory::empty(Arc::new(SystemClock)),
        &config(),
        "jira",
    )
    .await
    .expect_err("an inventory that was never loaded cannot confirm a server");

    assert_eq!(failure, RevocationFailure::PolicyStale);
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

    let transport = revoke_credential(&client, Some(&unreachable), &inventory(), &config(), "jira")
        .await
        .expect_err("a gateway that cannot be reached is a failure");
    assert_eq!(transport, RevocationFailure::GatewayUnreachable);

    let unconfigured = revoke_credential(&client, None, &inventory(), &config(), "jira")
        .await
        .expect_err("no configured gateway is the same dead end");
    assert_eq!(unconfigured, RevocationFailure::GatewayUnreachable);

    let gateway = stub_gateway(StatusCode::FORBIDDEN, "{}").await;
    let refusal = revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &inventory(),
        &config(),
        "jira",
    )
    .await
    .expect_err("a gateway that answers 403 has refused, not failed");
    assert_eq!(refusal, RevocationFailure::Denied);
    assert_ne!(refusal.code(), transport.code());
    gateway.stop();
}

#[tokio::test]
async fn each_gateway_refusal_maps_to_its_own_engine_code() {
    let client = reqwest::Client::new();
    for (status, expected) in [
        (StatusCode::BAD_REQUEST, RevocationFailure::Rejected),
        (
            StatusCode::UNAUTHORIZED,
            RevocationFailure::GatewayUnauthenticated,
        ),
        (StatusCode::FORBIDDEN, RevocationFailure::Denied),
        (StatusCode::NOT_FOUND, RevocationFailure::Rejected),
        (
            StatusCode::TOO_MANY_REQUESTS,
            RevocationFailure::RateLimited,
        ),
        (StatusCode::BAD_GATEWAY, RevocationFailure::Rejected),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            RevocationFailure::GatewayBusy,
        ),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            RevocationFailure::Rejected,
        ),
    ] {
        let gateway = stub_gateway(status, "{}").await;
        let failure = revoke_credential(
            &client,
            Some(&gateway.endpoint()),
            &inventory(),
            &config(),
            "jira",
        )
        .await
        .expect_err("a non-success answer is never a revocation");
        assert_eq!(failure, expected, "{status} maps to its own outcome");
        gateway.stop();
    }
}

#[tokio::test]
async fn a_gateway_answer_that_does_not_confirm_the_count_is_refused_not_read_as_zero() {
    let client = reqwest::Client::new();
    for body in [
        "{}",
        r#"{"data":{}}"#,
        r#"{"connections":[]}"#,
        r#"{"data":{"connections":[]}}"#,
        r#"{"data":[{"mcpServerId":"6b2a5b6e-4b7e-4e2a-9e1f-2c3d4e5f6a7b","purpose":"mcp_access"}]}"#,
        r#"{"data":[{"mcp_server_id":"6b2a5b6e-4b7e-4e2a-9e1f-2c3d4e5f6a7b","purpose":"mcp_access"}]}"#,
        r#"{"data":"none"}"#,
        "not json at all",
    ] {
        let gateway = stub_gateway(StatusCode::OK, body).await;
        let failure = revoke_credential(
            &client,
            Some(&gateway.endpoint()),
            &inventory(),
            &config(),
            "jira",
        )
        .await
        .expect_err("a shape mismatch must be loud, never a silent zero");
        assert_eq!(failure, RevocationFailure::Unusable, "{body}");
        gateway.stop();
    }
}

#[test]
fn every_failure_carries_its_own_code_status_and_message() {
    let codes: BTreeSet<&str> = ALL_FAILURES.iter().map(|failure| failure.code()).collect();
    assert_eq!(
        codes.len(),
        ALL_FAILURES.len(),
        "collapsing two outcomes onto one code loses the difference a developer acts on"
    );
    let messages: BTreeSet<&str> = ALL_FAILURES
        .iter()
        .map(|failure| failure.message())
        .collect();
    assert_eq!(messages.len(), ALL_FAILURES.len());
    for failure in ALL_FAILURES {
        assert!(!failure.message().is_empty());
        assert!(!failure.message().contains("://"));
        assert!(failure.status().is_client_error() || failure.status().is_server_error());
    }
}

#[test]
fn a_refusal_reaches_the_client_as_a_status_a_code_and_fixed_engine_text() {
    let response =
        crate::api_errors::ApiError::from(RevocationFailure::ServerUnidentified).into_response();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("mcp_server_unidentified")
    );
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store"),
        "a revocation answer is never cacheable"
    );
}

#[tokio::test]
async fn nothing_the_gateway_writes_is_reflected_to_the_caller_or_to_a_log_line() {
    const GATEWAY_PROSE: &str = "vault statement failed at mcp_user_credentials.sql:214";
    let gateway = stub_gateway(
        StatusCode::FORBIDDEN,
        &json!({ "error": GATEWAY_PROSE, "code": "gateway_internal" }).to_string(),
    )
    .await;
    let client = reqwest::Client::new();

    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    let failure = revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &inventory(),
        &config(),
        "jira",
    )
    .await
    .expect_err("a 403 is a refusal");
    drop(guard);
    gateway.stop();

    assert_eq!(failure, RevocationFailure::Denied);
    assert!(!failure.message().contains(GATEWAY_PROSE));
    let rendered = serde_json::to_string(&json!({
        "error": failure.message(),
        "code": failure.code(),
    }))
    .expect("the refusal serialises");
    assert!(!rendered.contains(GATEWAY_PROSE), "{rendered}");
    let log = captured.text();
    assert!(!log.contains(GATEWAY_PROSE), "{log}");
    assert!(!log.contains("test-session-token"), "{log}");
    assert!(
        !log.is_empty(),
        "the scan above must have something to scan"
    );
}

#[tokio::test]
async fn revoking_records_the_server_and_the_count_and_never_a_credential() {
    let gateway = stub_gateway(StatusCode::OK, &success_body(1)).await;
    let client = reqwest::Client::new();

    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    revoke_credential(
        &client,
        Some(&gateway.endpoint()),
        &inventory(),
        &config(),
        "jira",
    )
    .await
    .expect("the revocation completes");
    drop(guard);
    gateway.stop();

    let log = captured.text();
    assert!(log.contains("jira"), "{log}");
    assert!(!log.contains("test-session-token"), "{log}");
}

#[test]
fn a_console_id_is_percent_encoded_into_the_path_rather_than_pasted() {
    assert_eq!(encode_path_segment(SERVER_ID), SERVER_ID);
    assert_eq!(encode_path_segment("a/b"), "a%2Fb");
    assert_eq!(encode_path_segment("a?b#c"), "a%3Fb%23c");
    assert_eq!(encode_path_segment("a%2F"), "a%252F");
}

#[test]
fn the_route_the_clients_will_call_is_the_one_the_engine_registers() {
    const OPERATION: &str = "revokeMcpCredential";
    let route = crate::route_catalog::ROUTES
        .iter()
        .find(|spec| spec.operation_id == OPERATION)
        .expect("the operation is catalogued");
    assert_eq!(route.path, "/api/v1/mcp-servers/:serverName/credential");
    assert!(include_str!("api_v1/routes/mod.rs").contains("crate::mcp_revocation::revoke"));
}

#[test]
fn revoking_is_the_only_mcp_server_write_besides_authorization() {
    let verb_of = |operation: &str| {
        crate::route_catalog::ROUTES
            .iter()
            .find(|spec| spec.operation_id == operation)
            .map(|spec| (spec.verb, spec.path))
    };
    let mcp_writes: Vec<&str> = crate::route_catalog::ROUTES
        .iter()
        .filter(|spec| spec.path.starts_with("/api/v1/mcp-servers"))
        .filter(|spec| spec.verb != crate::route_catalog::Verb::Get)
        .map(|spec| spec.operation_id)
        .collect();
    assert_eq!(
        mcp_writes,
        vec!["startMcpServerAuthorization", "revokeMcpCredential"],
        "MCP servers are administrator managed, so no local connect or disconnect toggle exists"
    );
    assert_eq!(
        verb_of("revokeMcpCredential"),
        Some((
            crate::route_catalog::Verb::Delete,
            "/api/v1/mcp-servers/:serverName/credential"
        )),
        "revocation is a DELETE on the credential"
    );

    const INVENTORY: &str = concat!(
        include_str!("mcp_client/cache.rs"),
        include_str!("mcp_client/dispatch.rs"),
        include_str!("mcp_client/model.rs"),
        include_str!("mcp_client/routes.rs"),
        include_str!("mcp_client/testing.rs"),
        include_str!("mcp_client/wire.rs"),
        include_str!("mcp_client.rs"),
    );
    let inventory_production = INVENTORY
        .split("#[cfg(test)]")
        .next()
        .expect("the production half of the inventory module");
    assert!(
        !inventory_production.contains("/api/v1/mcp-credentials"),
        "reading the inventory must never reach the credential vault"
    );

    const REVOKE: &str = include_str!("mcp_revocation.rs");
    let revoke_production = REVOKE
        .split("#[cfg(test)]")
        .next()
        .expect("the production half of the revocation module");
    assert!(
        !revoke_production.contains("set_offered"),
        "revoking a credential must never change which tools are offered"
    );
}

const ALL_FAILURES: [RevocationFailure; 10] = [
    RevocationFailure::PolicyStale,
    RevocationFailure::UnknownServer,
    RevocationFailure::ServerUnidentified,
    RevocationFailure::GatewayUnreachable,
    RevocationFailure::GatewayUnauthenticated,
    RevocationFailure::Denied,
    RevocationFailure::RateLimited,
    RevocationFailure::GatewayBusy,
    RevocationFailure::Rejected,
    RevocationFailure::Unusable,
];

const fn position_in_all_failures(failure: RevocationFailure) -> usize {
    match failure {
        RevocationFailure::PolicyStale => 0,
        RevocationFailure::UnknownServer => 1,
        RevocationFailure::ServerUnidentified => 2,
        RevocationFailure::GatewayUnreachable => 3,
        RevocationFailure::GatewayUnauthenticated => 4,
        RevocationFailure::Denied => 5,
        RevocationFailure::RateLimited => 6,
        RevocationFailure::GatewayBusy => 7,
        RevocationFailure::Rejected => 8,
        RevocationFailure::Unusable => 9,
    }
}

#[test]
fn every_refusal_the_engine_can_emit_is_named_in_the_published_set() {
    for (index, failure) in ALL_FAILURES.iter().enumerate() {
        assert_eq!(
            position_in_all_failures(*failure),
            index,
            "position_in_all_failures is an exhaustive match, so a new variant cannot compile \
             until it is added to ALL_FAILURES too"
        );
    }
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../sdk/contract/mcp-revocation-codes.contract.json");
    let raw = std::fs::read(&path).unwrap_or_else(|error| {
        panic!("the shared revocation-code contract must be readable at {path:?}: {error}")
    });
    let contract: serde_json::Value =
        serde_json::from_slice(&raw).expect("the shared revocation-code contract is valid json");
    let entries = contract["codes"]
        .as_array()
        .expect("the contract publishes an array of codes");

    let published: BTreeSet<&str> = entries
        .iter()
        .map(|entry| {
            entry["code"]
                .as_str()
                .expect("a published code is a string")
        })
        .collect();
    let emitted: BTreeSet<&str> = ALL_FAILURES.iter().map(|failure| failure.code()).collect();
    assert_eq!(
        emitted, published,
        "the clients key their own wording off these codes and fall back to generic text for \
         anything else, so an unpublished code ships as vague text in every surface"
    );

    for entry in entries {
        let code = entry["code"]
            .as_str()
            .expect("a published code is a string");
        let status = entry["httpStatus"]
            .as_u64()
            .expect("a published code carries its http status");
        let failure = ALL_FAILURES
            .iter()
            .find(|candidate| candidate.code() == code)
            .expect("every published code is emitted by some variant");
        assert_eq!(
            u64::from(failure.status().as_u16()),
            status,
            "the published status for {code} disagrees with the engine"
        );
    }
}

#[test]
fn no_source_line_in_this_module_can_log_a_credential_or_a_bearer() {
    const SOURCE: &str = include_str!("mcp_revocation.rs");
    let production = SOURCE
        .split("#[cfg(test)]")
        .next()
        .expect("the production half of the module");
    let mut statements = 0;
    for (index, _) in production.match_indices("tracing::") {
        let statement = macro_statement(&production[index..]).to_ascii_lowercase();
        statements += 1;
        for forbidden in ["token", "authorization", "endpoint", "url"] {
            assert!(
                !statement.contains(forbidden),
                "a revocation log line must not record {forbidden:?}: {statement:?}"
            );
        }
    }
    assert_eq!(
        statements, 2,
        "both outcomes are logged, so the scan above is meaningful"
    );
    assert!(
        !production.contains("std::fs::write") && !production.contains("storage::"),
        "nothing on this path may persist a gateway credential"
    );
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
