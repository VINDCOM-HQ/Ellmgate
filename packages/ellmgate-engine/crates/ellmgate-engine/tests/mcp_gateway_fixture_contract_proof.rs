use std::collections::BTreeSet;

use ellmgate_engine::mcp_gateway_test_server::contract_binding::{
    AUTHORIZATION_CODES, GATEWAY_ENDPOINTS, REVOCATION_CODES, USER_CREDENTIALS, declared, keys_of,
    published_codes, published_failures, read,
};
use ellmgate_engine::mcp_gateway_test_server::{
    AuthorizationBehaviour, AuthorizationRefusal, GatewayRefusal, GovernedInventory,
    McpGatewayTestServer, PendingAuthorization,
};
use serde_json::{Value, json};

const SERVER: &str = "github";
const TOOL: &str = "search";

async fn fixture() -> McpGatewayTestServer {
    McpGatewayTestServer::start(
        GovernedInventory::offering(SERVER, &[TOOL])
            .with_pending(PendingAuthorization::new("jira")),
    )
    .await
}

async fn read_json(response: reqwest::Response) -> Value {
    let bytes = response.bytes().await.expect("the mock gateway answers");
    let envelope: Value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|error| panic!("the mock gateway answers json: {error}"));
    assert_eq!(
        keys_of(&envelope),
        BTreeSet::from([String::from("data")]),
        "every success body is the house data envelope"
    );
    envelope["data"].clone()
}

async fn get_json(server: &McpGatewayTestServer, path: &str) -> Value {
    let response = reqwest::Client::new()
        .get(format!("{}{path}", server.base_url()))
        .header("authorization", "Bearer test-session-token")
        .send()
        .await
        .expect("the mock gateway answers");
    read_json(response).await
}

async fn post_json(server: &McpGatewayTestServer, path: &str, body: Value) -> Value {
    let response = reqwest::Client::new()
        .post(format!("{}{path}", server.base_url()))
        .header("authorization", "Bearer test-session-token")
        .header("content-type", "application/json")
        .body(serde_json::to_vec(&body).expect("a request body serialises"))
        .send()
        .await
        .expect("the mock gateway answers");
    read_json(response).await
}

fn only(rows: &Value) -> &Value {
    rows.as_array()
        .expect("a contract-shaped list")
        .first()
        .expect("at least one row, or this assertion proves nothing")
}

#[tokio::test]
async fn the_inventory_the_mock_serves_is_exactly_the_shape_the_contract_publishes() {
    let contract = read(GATEWAY_ENDPOINTS);
    let response = &contract["endpoints"]["inventory"]["response"];
    let nested = &response["nested"];

    let server = fixture().await;
    let served = get_json(&server, "/api/v1/mcp-inventory").await;

    assert_eq!(
        keys_of(&served),
        declared(&response["fields"]),
        "McpInventoryPayload"
    );
    assert_eq!(
        keys_of(only(&served["servers"])),
        declared(&nested["McpInventoryServer"]),
        "McpInventoryServer"
    );
    assert_eq!(
        keys_of(only(&served["tools"])),
        declared(&nested["McpInventoryTool"]),
        "McpInventoryTool"
    );
    assert_eq!(
        keys_of(&only(&served["tools"])["function"]),
        declared(&nested["McpInventoryFunction"]),
        "McpInventoryFunction"
    );
    assert_eq!(
        keys_of(only(&served["serversPendingAuthorization"])),
        declared(&nested["McpPendingServer"]),
        "McpPendingServer"
    );

    assert_eq!(
        contract["endpoints"]["inventory"]["path"],
        json!("/api/v1/mcp-inventory")
    );
    assert_eq!(contract["endpoints"]["inventory"]["method"], json!("GET"));
}

#[tokio::test]
async fn the_call_payload_the_mock_returns_is_exactly_the_shape_the_contract_publishes() {
    let contract = read(GATEWAY_ENDPOINTS);
    let call = &contract["endpoints"]["call"];

    let server = fixture().await;
    let served = post_json(
        &server,
        &format!("/api/v1/mcp-servers/{SERVER}/tool-calls"),
        json!({ "tool": TOOL, "arguments": "{}", "gate": "not_required" }),
    )
    .await;

    assert_eq!(
        keys_of(&served),
        declared(&call["response"]["fields"]),
        "McpCallPayload"
    );
    assert_eq!(
        call["path"],
        json!("/api/v1/mcp-servers/{serverName}/tool-calls")
    );
    assert_eq!(call["method"], json!("POST"));

    assert_eq!(call["request"]["unknownFieldsRejected"], json!(true));
    let recorded = server.call_requests();
    assert_eq!(recorded.len(), 1);
    let sent: BTreeSet<String> = keys_of(recorded[0].body.as_ref().expect("a recorded body"));
    let accepted = declared(&call["request"]["fields"]);
    assert!(
        sent.is_subset(&accepted),
        "the mock recorded {sent:?}, which is not a subset of the accepted {accepted:?}"
    );
}

#[tokio::test]
async fn the_launch_the_mock_mints_is_exactly_the_shape_the_contract_publishes() {
    let contract = read(GATEWAY_ENDPOINTS);
    let authorizations = &contract["endpoints"]["authorizations"];

    let server = fixture().await;
    let served = post_json(
        &server,
        "/api/v1/mcp-servers/jira/authorizations",
        json!({}),
    )
    .await;

    assert_eq!(
        keys_of(&served),
        declared(&authorizations["response"]["fields"]),
        "BeginAuthorizationResult"
    );
    assert_eq!(
        authorizations["path"],
        json!("/api/v1/mcp-servers/{serverName}/authorizations")
    );
    assert_eq!(served["server"], json!("jira"));
    assert_eq!(authorizations["method"], json!("POST"));

    assert!(
        authorizations.get("request").is_none(),
        "the begin leg names the server in the path and takes no body"
    );
    let recorded = server.authorization_requests();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].path_server(), Some("jira"));
}

#[tokio::test]
async fn the_revocation_answer_carries_the_two_fields_the_credential_contract_publishes() {
    let credentials = read(USER_CREDENTIALS);
    let revocation = read(REVOCATION_CODES);

    let server = fixture().await;
    let listing = get_json(&server, "/api/v1/mcp-credentials").await;
    let status_fields = declared(&credentials["shapes"]["McpCredentialStatus"]["fields"]);
    assert!(status_fields.contains("mcpServerId"));
    assert!(status_fields.contains("purpose"));
    for connection in listing.as_array().expect("the listing is an array") {
        assert!(
            keys_of(connection).is_subset(&status_fields),
            "{connection}"
        );
    }
    let response = reqwest::Client::new()
        .delete(format!(
            "{}/api/v1/mcp-servers/6b2a5b6e-4b7e-4e2a-9e1f-2c3d4e5f6a7b/credential",
            server.base_url()
        ))
        .header("authorization", "Bearer test-session-token")
        .send()
        .await
        .expect("the mock gateway answers");
    assert_eq!(
        response.status().as_u16(),
        204,
        "a DELETE answers no content"
    );
    assert!(response.bytes().await.expect("answers").is_empty());

    assert_eq!(revocation["success"]["status"], json!(204));
    assert_eq!(
        revocation["nothingStored"]["code"],
        json!("mcp_credential_not_found")
    );
    assert_eq!(
        revocation["endpoint"],
        json!("DELETE /api/v1/mcp-servers/{serverName}/credential")
    );
}

#[tokio::test]
async fn the_mock_can_refuse_with_every_failure_the_endpoint_contract_publishes_and_no_others() {
    let contract = read(GATEWAY_ENDPOINTS);
    let published = published_failures(&contract["failures"]);
    let offered: BTreeSet<(u16, Option<String>)> = GatewayRefusal::ALL
        .iter()
        .map(|refusal| {
            (
                refusal.status().as_u16(),
                refusal.error_code().map(str::to_string),
            )
        })
        .collect();

    assert_eq!(
        offered, published,
        "the mock's refusal vocabulary must be the gateway's published one exactly: \
         a refusal the gateway never sends proves nothing, and one it does send that \
         the mock cannot produce is an untested branch"
    );
}

#[tokio::test]
async fn the_mock_can_refuse_the_begin_leg_the_way_the_contract_says_the_gateway_does() {
    let contract = read(GATEWAY_ENDPOINTS);
    let published = published_failures(&contract["endpoints"]["authorizations"]["failures"]);
    let offered: BTreeSet<(u16, Option<String>)> = AuthorizationRefusal::ALL
        .iter()
        .map(|refusal| {
            (
                refusal.status().as_u16(),
                refusal.error_code().map(str::to_string),
            )
        })
        .collect();

    assert!(
        published.is_subset(&offered),
        "the mock cannot produce {:?}, which the begin leg publishes",
        published.difference(&offered).collect::<Vec<_>>()
    );

    let auth_line = contract["endpoints"]["authorizations"]["auth"]
        .as_str()
        .expect("the begin leg documents its auth");
    assert!(auth_line.contains("unauthenticated is 401"));
    assert!(
        published_failures(&contract["failures"])
            .iter()
            .any(|(status, code)| *status == 403 && code.as_deref() == Some("mcp_tool_denied"))
    );
}

#[tokio::test]
async fn every_refusal_the_mock_can_serve_is_answered_by_a_code_the_engine_publishes() {
    let authorization = published_codes(&read(AUTHORIZATION_CODES));
    let revocation = published_codes(&read(REVOCATION_CODES));

    for expected in [
        "mcp_authorization_rejected",
        "mcp_gateway_unauthenticated",
        "mcp_authorization_unconfigured",
        "mcp_authorization_denied",
        "mcp_authorization_rate_limited",
        "mcp_authorization_provider_unavailable",
        "mcp_authorization_unavailable",
        "mcp_authorization_unusable",
        "mcp_authorization_expired",
    ] {
        assert!(
            authorization.contains(expected),
            "{expected} is not in the published authorisation vocabulary"
        );
    }
    for expected in [
        "mcp_gateway_unauthenticated",
        "mcp_revocation_denied",
        "mcp_revocation_rate_limited",
        "mcp_revocation_unavailable",
        "mcp_revocation_rejected",
        "mcp_revocation_unusable",
    ] {
        assert!(
            revocation.contains(expected),
            "{expected} is not in the published revocation vocabulary"
        );
    }
}

#[tokio::test]
async fn the_mock_can_be_configured_unmodified_unreachable_and_slow() {
    let server = fixture().await;
    let client = reqwest::Client::new();

    server.set_inventory(GovernedInventory::offering("jira", &["issue", "comment"]));
    let served = get_json(&server, "/api/v1/mcp-inventory").await;
    let names: Vec<&str> = served["tools"]
        .as_array()
        .expect("tools")
        .iter()
        .filter_map(|tool| tool["wireName"].as_str())
        .collect();
    assert_eq!(names, vec!["issue", "comment"]);

    server.set_inventory_behaviour(
        ellmgate_engine::mcp_gateway_test_server::InventoryBehaviour::Unmodified,
    );
    let status = client
        .get(format!("{}/api/v1/mcp-inventory", server.base_url()))
        .send()
        .await
        .expect("answers")
        .status();
    assert_eq!(status.as_u16(), 304);

    server.set_authorization_behaviour(AuthorizationBehaviour::Slow(
        std::time::Duration::from_secs(30),
    ));
    let timed_out = client
        .post(format!(
            "{}/api/v1/mcp-servers/jira/authorizations",
            server.base_url()
        ))
        .timeout(std::time::Duration::from_millis(250))
        .send()
        .await
        .is_err();
    assert!(timed_out, "the slow mode must actually be slow");

    let endpoint = server.stop();
    let refused = client
        .get(format!("{}/api/v1/mcp-inventory", endpoint.base_url))
        .timeout(std::time::Duration::from_secs(2))
        .send()
        .await
        .is_err();
    assert!(refused, "a stopped mock must refuse the connection");
}

#[tokio::test]
async fn the_mock_records_what_the_engine_sent_and_never_prints_the_bearer() {
    let server = fixture().await;
    let _ = get_json(&server, "/api/v1/mcp-inventory").await;

    let recorded = server.inventory_requests();
    assert_eq!(recorded.len(), 1);
    assert!(recorded[0].bearer_presented());
    assert_eq!(
        recorded[0].authorization.as_deref(),
        Some("Bearer test-session-token"),
        "the raw value is available to an assertion"
    );
    assert!(
        !format!("{:?}", recorded[0]).contains("test-session-token"),
        "but a debug print of a recorded request must never carry the bearer"
    );

    server.forget_requests();
    assert_eq!(server.request_count(), 0);
}
