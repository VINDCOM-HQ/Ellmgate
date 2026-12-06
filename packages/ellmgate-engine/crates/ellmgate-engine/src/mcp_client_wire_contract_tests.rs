use super::*;
use crate::mcp_client::dispatch::{WireCallPayload, call_body};
use crate::mcp_client::wire::{
    WireFunction, WireInventory, WirePendingServer, WireServer, WireTool,
};

fn contract() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../sdk/contract/mcp-gateway-endpoints.contract.json");
    let raw = std::fs::read(&path).unwrap_or_else(|error| {
        panic!("the shared MCP wire contract must be readable at {path:?}: {error}")
    });
    serde_json::from_slice(&raw).expect("the shared MCP wire contract is valid json")
}

fn declared(list: &Value) -> BTreeSet<String> {
    list.as_array()
        .expect("a contract field list is an array")
        .iter()
        .map(|field| {
            field
                .as_str()
                .expect("a contract field name is a string")
                .to_string()
        })
        .collect()
}

fn serde_fields<T: Serialize + Default>() -> BTreeSet<String> {
    fields_of(&T::default())
}

fn fields_of<T: Serialize>(value: &T) -> BTreeSet<String> {
    serde_json::to_value(value)
        .expect("a wire struct serialises")
        .as_object()
        .expect("a wire struct is an object")
        .keys()
        .cloned()
        .collect()
}

fn sample_server() -> WireServer {
    serde_json::from_value(json!({ "gateRequirement": "none" })).expect("a minimal server parses")
}

fn sample_tool() -> WireTool {
    serde_json::from_value(json!({ "severity": "read", "gateRequirement": "none" }))
        .expect("a minimal tool parses")
}

fn assert_subset(read: &BTreeSet<String>, served: &BTreeSet<String>, what: &str) {
    let unknown: Vec<&String> = read.difference(served).collect();
    assert!(
        unknown.is_empty(),
        "{what} reads {unknown:?}, which the gateway does not serve: a field that is not served \
         deserialises to a default and is indistinguishable from a real value"
    );
}

#[test]
fn every_inventory_field_the_engine_reads_is_one_the_gateway_serves() {
    let contract = contract();
    let response = &contract["endpoints"]["inventory"]["response"];
    let nested = &response["nested"];
    assert_subset(
        &serde_fields::<WireInventory>(),
        &declared(&response["fields"]),
        "WireInventory",
    );
    assert_subset(
        &fields_of(&sample_server()),
        &declared(&nested["McpInventoryServer"]),
        "WireServer",
    );
    assert_subset(
        &fields_of(&sample_tool()),
        &declared(&nested["McpInventoryTool"]),
        "WireTool",
    );
    assert_subset(
        &serde_fields::<WireFunction>(),
        &declared(&nested["McpInventoryFunction"]),
        "WireFunction",
    );
    assert_subset(
        &serde_fields::<WirePendingServer>(),
        &declared(&nested["McpPendingServer"]),
        "WirePendingServer",
    );
}

#[test]
fn the_fields_the_gate_depends_on_are_all_in_the_contract() {
    let contract = contract();
    let nested = &contract["endpoints"]["inventory"]["response"]["nested"];
    let tool = declared(&nested["McpInventoryTool"]);
    for field in [
        "wireName",
        "serverName",
        "definitionHash",
        "severity",
        "gateRequirement",
        "function",
    ] {
        assert!(tool.contains(field), "the gate depends on tools[].{field}");
    }
    let server = declared(&nested["McpInventoryServer"]);
    assert!(server.contains("generation"));
    assert!(server.contains("serverName"));
}

#[test]
fn every_field_the_engine_sends_is_one_the_gateway_accepts() {
    let contract = contract();
    let request = &contract["endpoints"]["call"]["request"];
    assert_eq!(
        request["unknownFieldsRejected"],
        json!(true),
        "the assertion below only matters because an unknown field is a 400"
    );
    let accepted = declared(&request["fields"]);
    let body = call_body(
        &testing::tool_entry("srv__tool", Severity::Read),
        "srv__tool",
        &json!({ "q": "x" }),
        "gen-1",
        Some("conformance-persona"),
    );
    let sent: BTreeSet<String> = serde_json::to_value(&body)
        .expect("the call body serialises")
        .as_object()
        .expect("the call body is an object")
        .keys()
        .cloned()
        .collect();
    assert_subset(&sent, &accepted, "the call request body");
    for required in declared(&request["required"]) {
        assert!(
            sent.contains(&required),
            "the call body must send {required}"
        );
    }
}

#[test]
fn every_field_the_engine_reads_back_is_one_the_gateway_returns() {
    let contract = contract();
    assert_subset(
        &serde_fields::<WireCallPayload>(),
        &declared(&contract["endpoints"]["call"]["response"]["fields"]),
        "WireCallPayload",
    );
}

#[test]
fn every_governance_error_code_the_engine_routes_on_is_one_the_gateway_emits() {
    let contract = contract();
    let emitted: BTreeSet<String> = contract["failures"]
        .as_array()
        .expect("the contract lists failures")
        .iter()
        .filter_map(|failure| failure["ellmgateErrorCode"].as_str())
        .map(str::to_string)
        .collect();
    for code in [
        CODE_AUTH_REQUIRED,
        CODE_TOOL_DENIED,
        CODE_DEFINITION_DRIFT,
        CODE_GATE_REQUIRED,
        CODE_SERVER_UNAVAILABLE,
    ] {
        assert!(
            emitted.contains(code),
            "the engine routes on {code}, which the gateway does not emit"
        );
    }
}

#[test]
fn the_gate_and_requirement_vocabularies_match_the_contract() {
    let contract = contract();
    let requirements = declared(&contract["enums"]["gateRequirement"]);
    assert!(requirements.contains("none"));
    let attestations = declared(&contract["enums"]["gateAttestation"]);
    assert!(attestations.contains(GATE_ATTESTATION_APPROVED));
    assert!(attestations.contains(GATE_ATTESTATION_NOT_REQUIRED));

    for requirement in requirements {
        let parsed: ellmgate_gateway_api::mcp::McpGateRequirementValue =
            serde_json::from_value(json!(requirement)).expect("every declared requirement parses");
        let tool = ToolEntry {
            gate_requirement: parsed,
            ..testing::tool_entry("srv__tool", Severity::Read)
        };
        if requirement == "none" {
            assert!(!tool.requires_human_gate());
        } else {
            assert!(
                tool.requires_human_gate(),
                "{requirement} must force a gate"
            );
            assert_eq!(tool.attestation(), GATE_ATTESTATION_APPROVED);
        }
    }
}
