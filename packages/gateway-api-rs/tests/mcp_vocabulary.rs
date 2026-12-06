use std::collections::BTreeSet;
use std::path::PathBuf;

use ellmgate_gateway_api::openapi;
use serde_json::Value;

fn contract(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sdk")
        .join("contract")
        .join(name);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{} is unreadable: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn declared(list: &Value) -> BTreeSet<String> {
    list.as_array()
        .unwrap_or_else(|| panic!("field list is an array: {list}"))
        .iter()
        .map(|entry| {
            entry
                .as_str()
                .unwrap_or_else(|| panic!("field name: {entry}"))
                .to_string()
        })
        .collect()
}

fn properties(schemas: &serde_json::Map<String, Value>, name: &str) -> BTreeSet<String> {
    schemas
        .get(name)
        .and_then(|schema| schema["properties"].as_object())
        .unwrap_or_else(|| panic!("{name} is a component schema with properties"))
        .keys()
        .cloned()
        .collect()
}

fn components() -> serde_json::Map<String, Value> {
    openapi::component_schemas()
}

#[test]
fn the_inventory_shapes_match_the_mcp_endpoint_vocabulary() {
    let contract = contract("mcp-gateway-endpoints.contract.json");
    let schemas = components();
    let inventory = &contract["endpoints"]["inventory"]["response"];
    assert_eq!(inventory["struct"], "McpInventoryPayload");
    assert_eq!(
        properties(&schemas, "McpInventoryPayload"),
        declared(&inventory["fields"])
    );
    for nested in [
        "McpInventoryServer",
        "McpInventoryTool",
        "McpInventoryFunction",
        "McpPendingServer",
    ] {
        assert_eq!(
            properties(&schemas, nested),
            declared(&inventory["nested"][nested]),
            "{nested}"
        );
    }
}

#[test]
fn the_call_shapes_match_the_mcp_endpoint_vocabulary() {
    let contract = contract("mcp-gateway-endpoints.contract.json");
    let schemas = components();
    let call = &contract["endpoints"]["call"];
    assert_eq!(call["request"]["struct"], "McpToolCallRequest");
    assert_eq!(
        properties(&schemas, "McpToolCallRequest"),
        declared(&call["request"]["fields"])
    );
    let required: BTreeSet<String> = declared(&schemas["McpToolCallRequest"]["required"]);
    assert_eq!(required, declared(&call["request"]["required"]));
    assert_eq!(schemas["McpToolCallRequest"]["additionalProperties"], false);
    assert_eq!(
        properties(&schemas, "McpCallPayload"),
        declared(&call["response"]["fields"])
    );
}

#[test]
fn the_authorization_shapes_match_the_mcp_endpoint_vocabulary() {
    let contract = contract("mcp-gateway-endpoints.contract.json");
    let schemas = components();
    let begin = &contract["endpoints"]["authorizations"];
    assert!(begin["request"].is_null());
    assert_eq!(begin["response"]["struct"], "BeginAuthorizationResult");
    assert_eq!(
        properties(&schemas, "BeginAuthorizationResult"),
        declared(&begin["response"]["fields"])
    );
}

#[test]
fn the_inventory_query_matches_the_mcp_endpoint_vocabulary() {
    let contract = contract("mcp-gateway-endpoints.contract.json");
    let queries = openapi::query_schemas();
    let query = &contract["endpoints"]["inventory"]["query"];
    assert_eq!(query["struct"], "McpInventoryQuery");
    assert_eq!(
        properties(&queries, "McpInventoryQuery"),
        declared(&query["fields"])
    );
    assert_eq!(queries["McpInventoryQuery"]["additionalProperties"], false);
}

#[test]
fn the_declared_paths_are_routes_in_the_catalogue() {
    let contract = contract("mcp-gateway-endpoints.contract.json");
    let endpoints = contract["endpoints"]
        .as_object()
        .expect("endpoints is an object");
    for (key, endpoint) in endpoints {
        let method = endpoint["method"]
            .as_str()
            .expect("method")
            .to_ascii_lowercase();
        let path = endpoint["path"].as_str().expect("path");
        assert!(
            ellmgate_gateway_api::routes::ROUTES
                .iter()
                .any(|route| route.method.as_str() == method && route.path == path),
            "{key}: {method} {path} is not in the route catalogue"
        );
    }
}

#[test]
fn the_connection_status_matches_the_user_credential_vocabulary() {
    let contract = contract("mcp-user-credentials.contract.json");
    let schemas = components();
    assert_eq!(
        properties(&schemas, "McpCredentialStatus"),
        declared(&contract["shapes"]["McpCredentialStatus"]["fields"])
    );
    for (schema, vocabulary) in [
        ("McpCredentialState", "McpCredentialState"),
        ("McpAudienceBinding", "McpAudienceBinding"),
        ("McpTokenType", "McpTokenType"),
    ] {
        assert_eq!(
            declared(&schemas[schema]["enum"]),
            declared(&contract["enums"][vocabulary]["values"]),
            "{schema}"
        );
    }
    assert!(!schemas.contains_key("McpConnectionRevoked"));
}
