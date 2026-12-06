use super::*;

const CONTRACT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../sdk/contract/mcp-gateway-endpoints.contract.json"
));

fn contract_json() -> Value {
    serde_json::from_str(CONTRACT).expect("the shared contract fixture parses")
}

fn declared(list: &Value) -> Vec<String> {
    let mut out: Vec<String> = list
        .as_array()
        .expect("field list is an array")
        .iter()
        .map(|entry| entry.as_str().expect("field name is a string").to_string())
        .collect();
    out.sort();
    out
}

#[test]
fn the_declared_paths_and_methods_are_the_ones_the_router_registers() {
    let contract = contract_json();
    let routes = include_str!("../../mod.rs");
    for (key, method, handler) in [
        ("inventory", "GET", "mcp::get_inventory"),
        ("call", "POST", "mcp::post_call"),
    ] {
        let endpoint = &contract["endpoints"][key];
        let path = endpoint["path"].as_str().expect("path is a string");
        assert_eq!(endpoint["method"].as_str(), Some(method));
        assert!(
            routes.contains(&format!(r#""{path}""#)),
            "{path} must be registered"
        );
        assert!(routes.contains(handler));
    }
}

#[test]
fn every_declared_failure_maps_to_the_status_and_code_the_gateway_actually_returns() {
    use axum::response::IntoResponse;

    let contract = contract_json();
    let declared_failures = contract["failures"]
        .as_array()
        .expect("failures is an array");

    let produced: Vec<(&str, GatewayError)> = vec![
        (
            "mcp_authorization_required",
            mcp_call_failure(&McpToolError::AuthRequired),
        ),
        ("mcp_tool_denied", mcp_call_failure(&McpToolError::Denied)),
        (
            "mcp_definition_drift",
            mcp_call_failure(&McpToolError::DriftBlocked),
        ),
        (
            "mcp_gate_required",
            mcp_call_failure(&McpToolError::GateRequired),
        ),
        (
            "mcp_server_unavailable",
            mcp_call_failure(&McpToolError::Unavailable),
        ),
        (
            "mcp_server_unavailable",
            mcp_call_failure(&McpToolError::Failed("boom".to_string())),
        ),
    ];

    for (code, error) in produced {
        let entry = declared_failures
            .iter()
            .find(|failure| failure["ellmgateErrorCode"].as_str() == Some(code))
            .unwrap_or_else(|| panic!("{code} must be declared in the shared contract"));
        let expected = entry["status"].as_u64().expect("status is a number");
        let response = error.into_response();
        assert_eq!(u64::from(response.status().as_u16()), expected, "{code}");
        assert_eq!(
            response
                .headers()
                .get("x-ellmgate-error-code")
                .and_then(|value| value.to_str().ok()),
            Some(code)
        );
    }
}

#[test]
fn every_declared_enum_value_is_one_the_gateway_speaks() {
    let contract = contract_json();
    let enums = &contract["enums"];

    assert_eq!(
        declared(&enums["gateRequirement"]),
        vec!["human_gate".to_string(), "none".to_string()]
    );
    assert_eq!(McpGateRequirement::None.enforced_wire_value(), "none");
    assert_eq!(
        McpGateRequirement::HumanGate.enforced_wire_value(),
        "human_gate"
    );

    for value in declared(&enums["gateAttestation"]) {
        assert!(
            McpGateAttestation::from_wire(Some(&value)).is_ok(),
            "{value} must be an accepted attestation"
        );
    }
    for attribution in declared(&enums["gateAttribution"]) {
        assert!(attribution.starts_with("gate:"));
    }
    assert_eq!(
        declared(&enums["gateAttribution"]).len(),
        3,
        "approved, not_required and absent are the whole attribution set"
    );
    assert_eq!(
        declared(&enums["governanceMode"]),
        vec!["enforce".to_string(), "observe".to_string()]
    );
    assert_eq!(McpGovernanceMode::Enforce.as_str(), "enforce");
    assert_eq!(McpGovernanceMode::Observe.as_str(), "observe");
    let pending_reasons = declared(&enums["pendingReason"]);
    assert!(
        pending_reasons.contains(&MCP_PENDING_REASON_USER_AUTHORIZATION.to_string()),
        "the token the wire has always carried must stay declared"
    );
    let mut emitted: Vec<String> = McpUnavailableReason::ALL
        .iter()
        .map(|reason| reason.as_wire().to_string())
        .collect();
    emitted.sort();
    assert_eq!(
        pending_reasons, emitted,
        "every reason the gateway can publish must be declared in the shared contract"
    );
}
