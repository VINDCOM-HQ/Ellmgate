use super::*;
use crate::mcp_tool_hash::{McpToolDefinition, mcp_tool_definition_hash};

const FIXTURE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../sdk/contract/mcp-canonical-hash.fixture.json"
));

#[derive(Deserialize)]
struct DivergenceCase {
    literal: String,
    #[serde(rename = "serdeJsonBits")]
    serde_json_bits: String,
    #[serde(rename = "correctIeee754Bits")]
    correct_ieee754_bits: String,
}

#[derive(Deserialize)]
struct KnownDivergences {
    cases: Vec<DivergenceCase>,
}

#[derive(Deserialize)]
struct Fixture {
    #[serde(rename = "knownDivergences")]
    known_divergences: KnownDivergences,
}

fn divergences() -> Vec<DivergenceCase> {
    let fixture: Fixture = serde_json::from_str(FIXTURE).expect("shared fixture parses");
    assert!(
        !fixture.known_divergences.cases.is_empty(),
        "fixture must carry the recorded serde_json divergences"
    );
    fixture.known_divergences.cases
}

fn bits(value: &Value) -> String {
    let double = value.as_f64().expect("number is representable");
    format!("{:016x}", double.to_bits())
}

fn tool_with_literal(literal: &str) -> String {
    format!(
        "{{\"name\":\"quote\",\"inputSchema\":{{\"type\":\"object\",\"properties\":{{\"limit\":{{\"type\":\"number\",\"maximum\":{literal}}}}}}},\"requiresUserInteraction\":false}}"
    )
}

fn definition_hash_from(text: &str, value: Value) -> String {
    let _ = text;
    let tool: McpToolDefinition =
        serde_json::from_value(value).expect("tool definition deserialises");
    mcp_tool_definition_hash(&tool).expect("definition hashes")
}

#[test]
fn ingest_parses_every_recorded_divergence_the_way_javascript_does() {
    for case in divergences() {
        let parsed = parse_mcp_ingest_json(&case.literal).expect("ingest parses the literal");
        assert_eq!(
            bits(&parsed),
            case.correct_ieee754_bits,
            "mcp ingest must agree with JavaScript for {}",
            case.literal
        );
        assert_ne!(
            bits(&parsed),
            case.serde_json_bits,
            "recorded divergence for {} is no longer a divergence",
            case.literal
        );
    }
}

#[test]
fn plain_serde_json_still_diverges_so_the_ingest_fix_is_load_bearing() {
    for case in divergences() {
        let via_serde: Value =
            serde_json::from_str(&case.literal).expect("serde_json parses the literal");
        assert_eq!(
            bits(&via_serde),
            case.serde_json_bits,
            "serde_json behaviour for {} changed; re-derive the fixture",
            case.literal
        );
    }
}

#[test]
fn a_tool_schema_carrying_a_high_precision_literal_hashes_identically_in_both_planes() {
    for case in divergences() {
        let tool_json = tool_with_literal(&case.literal);
        let ingested = parse_mcp_ingest_json(&tool_json).expect("ingest parses the tool");
        let via_serde: Value =
            serde_json::from_str(&tool_json).expect("serde_json parses the tool");

        let reference_double: f64 = case.literal.parse().expect("std parses the literal");
        let mut reference = ingested.clone();
        reference
            .get_mut("inputSchema")
            .and_then(|schema| schema.get_mut("properties"))
            .and_then(|properties| properties.get_mut("limit"))
            .and_then(|limit| limit.get_mut("maximum"))
            .map(|maximum| {
                *maximum = Value::Number(
                    Number::from_f64(reference_double).expect("finite reference double"),
                );
            })
            .expect("reference literal is addressable");

        let ingested_hash = definition_hash_from(&tool_json, ingested);
        let reference_hash = definition_hash_from(&tool_json, reference);
        let serde_hash = definition_hash_from(&tool_json, via_serde);

        assert_eq!(
            ingested_hash, reference_hash,
            "ingest hash must equal the hash of the JavaScript-parsed double for {}",
            case.literal
        );
        assert_ne!(
            ingested_hash, serde_hash,
            "plain serde_json ingest would have reported drift for {}",
            case.literal
        );
    }
}

#[test]
fn integers_that_fit_stay_integers_so_schemas_round_trip_unchanged() {
    let parsed = parse_mcp_ingest_json("{\"maximum\":9007199254740991,\"minimum\":-3}")
        .expect("ingest parses");
    assert_eq!(
        serde_json::to_string(&parsed).expect("re-serialises"),
        "{\"maximum\":9007199254740991,\"minimum\":-3}"
    );
}

#[test]
fn ingest_agrees_with_serde_json_on_every_ordinary_document() {
    let documents = [
        "{}",
        "[]",
        "null",
        "true",
        "false",
        "0",
        "-0.0",
        "1e21",
        "5e-324",
        "\"caf\\u00e9\"",
        "\"\\ud83d\\ude00\"",
        "\"tab\\tnewline\\nquote\\\"slash\\/back\\\\\"",
        "{\"b\":1,\"a\":[1,2,{\"c\":null}]}",
        "  {\n  \"spaced\" : [ 1 , 2 ]\n}  ",
        "{\"dup\":1,\"dup\":2}",
    ];
    for document in documents {
        let ingested = parse_mcp_ingest_json(document)
            .unwrap_or_else(|error| panic!("ingest parses {document}: {error}"));
        let via_serde: Value = serde_json::from_str(document)
            .unwrap_or_else(|error| panic!("serde_json parses {document}: {error}"));
        assert_eq!(ingested, via_serde, "ingest disagrees on {document}");
    }
}

#[test]
fn ingest_rejects_what_serde_json_rejects() {
    let malformed = [
        "",
        "{",
        "[1,]",
        "{\"a\":}",
        "{a:1}",
        "01",
        "1.",
        ".5",
        "+1",
        "nul",
        "\"\\ud800\"",
        "{\"\\udc00\":1}",
        "\"raw\u{1}control\"",
        "{} trailing",
        "1e400",
    ];
    for document in malformed {
        assert!(
            parse_mcp_ingest_json(document).is_err(),
            "ingest must reject {document}"
        );
        assert!(
            serde_json::from_str::<Value>(document).is_err(),
            "serde_json must reject {document}"
        );
    }
}

#[test]
fn ingest_refuses_nesting_past_the_supported_depth() {
    let deep = format!(
        "{}{}",
        "[".repeat(MAX_MCP_INGEST_DEPTH + 2),
        "]".repeat(MAX_MCP_INGEST_DEPTH + 2)
    );
    assert_eq!(
        parse_mcp_ingest_json(&deep),
        Err(McpIngestJsonError::DepthExceeded)
    );
    let shallow = format!("{}{}", "[".repeat(8), "]".repeat(8));
    assert!(parse_mcp_ingest_json(&shallow).is_ok());
}

#[test]
fn policy_wire_name_matches_the_console_convention() {
    assert_eq!(
        mcp_policy_wire_name("github", "Search_Code"),
        "github__search_code"
    );
    assert_eq!(mcp_policy_wire_name("Jira", "issue.get"), "jira__issue.get");
}

#[test]
fn per_principal_credential_modes_are_recognised_and_unknown_modes_fail_closed() {
    assert!(!McpCredentialMode::from_wire(None).is_per_principal());
    assert!(!McpCredentialMode::from_wire(Some("tenant_shared")).is_per_principal());
    assert!(McpCredentialMode::from_wire(Some("per_user_oauth")).is_per_principal());
    assert!(McpCredentialMode::from_wire(Some("ema")).is_per_principal());
    assert!(McpCredentialMode::from_wire(Some("identity_forward")).is_per_principal());
    assert!(McpCredentialMode::from_wire(Some("something_new")).is_per_principal());
}

#[test]
fn an_absent_gate_requirement_is_none_and_an_unrecognised_one_fails_closed() {
    assert_eq!(
        McpGateRequirement::from_wire(None),
        McpGateRequirement::None
    );
    assert_eq!(
        McpGateRequirement::from_wire(Some("  ")),
        McpGateRequirement::None
    );
    assert_eq!(
        McpGateRequirement::from_wire(Some("none")),
        McpGateRequirement::None
    );
    assert_eq!(
        McpGateRequirement::from_wire(Some("human_gate")),
        McpGateRequirement::HumanGate
    );
    for unknown in ["Human_Gate", "interactive", "off", "false"] {
        assert_eq!(
            McpGateRequirement::from_wire(Some(unknown)),
            McpGateRequirement::Unrecognised,
            "{unknown} must not be read as a recognised requirement"
        );
        assert!(McpGateRequirement::from_wire(Some(unknown)).requires_human_gate());
    }
    assert!(!McpGateRequirement::None.requires_human_gate());
    assert_eq!(McpGateRequirement::None.enforced_wire_value(), "none");
    assert_eq!(
        McpGateRequirement::Unrecognised.enforced_wire_value(),
        "human_gate"
    );
}

#[test]
fn the_gate_policy_names_servers_and_can_be_flipped_deployment_wide() {
    let none = McpGatePolicy::new(None, None);
    assert_eq!(none.requirement_for("github"), McpGateRequirement::None);

    let named = McpGatePolicy::new(None, Some(" GitHub , ,jira "));
    assert_eq!(
        named.requirement_for("github"),
        McpGateRequirement::HumanGate
    );
    assert_eq!(named.requirement_for("JIRA"), McpGateRequirement::HumanGate);
    assert_eq!(named.requirement_for("notion"), McpGateRequirement::None);

    let flipped = McpGatePolicy::new(Some("human_gate"), None);
    assert!(flipped.requirement_for("anything").requires_human_gate());

    let malformed = McpGatePolicy::new(Some("sometimes"), None);
    assert!(malformed.requirement_for("anything").requires_human_gate());
}

#[test]
fn a_gate_attestation_is_never_silently_upgraded_or_downgraded() {
    assert_eq!(
        McpGateAttestation::from_wire(None),
        Ok(McpGateAttestation::Absent)
    );
    assert_eq!(
        McpGateAttestation::from_wire(Some("approved")),
        Ok(McpGateAttestation::Approved)
    );
    assert_eq!(
        McpGateAttestation::from_wire(Some("not_required")),
        Ok(McpGateAttestation::NotRequired)
    );
    for rejected in ["Approved", " approved", "true", "", "human"] {
        assert!(
            McpGateAttestation::from_wire(Some(rejected)).is_err(),
            "{rejected} must be rejected rather than interpreted"
        );
    }
    assert!(McpGateAttestation::Approved.claims_human_gate());
    assert!(!McpGateAttestation::NotRequired.claims_human_gate());
    assert!(!McpGateAttestation::Absent.claims_human_gate());
}

#[test]
fn the_generation_is_order_independent_and_moves_on_any_governed_field() {
    let base = mcp_inventory_generation(
        "mcp-grant-v1",
        [
            McpGenerationEntry {
                policy_name: "github__search",
                definition_hash: "h1",
                severity: "read",
                gate_requirement: "none",
            },
            McpGenerationEntry {
                policy_name: "github__write",
                definition_hash: "h2",
                severity: "write",
                gate_requirement: "none",
            },
        ],
    );
    let reordered = mcp_inventory_generation(
        "mcp-grant-v1",
        [
            McpGenerationEntry {
                policy_name: "github__write",
                definition_hash: "h2",
                severity: "write",
                gate_requirement: "none",
            },
            McpGenerationEntry {
                policy_name: "github__search",
                definition_hash: "h1",
                severity: "read",
                gate_requirement: "none",
            },
        ],
    );
    assert_eq!(base, reordered);
    assert_eq!(base.len(), 64);

    for changed in [
        McpGenerationEntry {
            policy_name: "github__searched",
            definition_hash: "h1",
            severity: "read",
            gate_requirement: "none",
        },
        McpGenerationEntry {
            policy_name: "github__search",
            definition_hash: "h1-moved",
            severity: "read",
            gate_requirement: "none",
        },
        McpGenerationEntry {
            policy_name: "github__search",
            definition_hash: "h1",
            severity: "destructive",
            gate_requirement: "none",
        },
        McpGenerationEntry {
            policy_name: "github__search",
            definition_hash: "h1",
            severity: "read",
            gate_requirement: "human_gate",
        },
    ] {
        let moved = mcp_inventory_generation(
            "mcp-grant-v1",
            [
                changed,
                McpGenerationEntry {
                    policy_name: "github__write",
                    definition_hash: "h2",
                    severity: "write",
                    gate_requirement: "none",
                },
            ],
        );
        assert_ne!(base, moved);
    }

    assert_ne!(
        base,
        mcp_inventory_generation(
            "mcp-grant-v2",
            [
                McpGenerationEntry {
                    policy_name: "github__search",
                    definition_hash: "h1",
                    severity: "read",
                    gate_requirement: "none",
                },
                McpGenerationEntry {
                    policy_name: "github__write",
                    definition_hash: "h2",
                    severity: "write",
                    gate_requirement: "none",
                },
            ],
        )
    );
    assert_ne!(base, mcp_inventory_generation("mcp-grant-v1", []));
}

#[test]
fn a_generation_field_cannot_be_forged_by_smuggling_a_separator() {
    let split = mcp_inventory_generation(
        "mcp-grant-v1",
        [McpGenerationEntry {
            policy_name: "a",
            definition_hash: "b",
            severity: "c",
            gate_requirement: "d",
        }],
    );
    let joined = mcp_inventory_generation(
        "mcp-grant-v1",
        [McpGenerationEntry {
            policy_name: "a\u{1f}b",
            definition_hash: "c",
            severity: "d",
            gate_requirement: "",
        }],
    );
    assert_ne!(split, joined);
}

#[test]
fn the_decision_answers_which_servers_the_principal_may_reach() {
    let access = ResolvedMcpAccess {
        policy_version: "mcp-grant-v1".to_string(),
        policy_source: "mcp_grant".to_string(),
        principal_status: "active".to_string(),
        servers: vec![
            ResolvedMcpAccessServer {
                name: "github".to_string(),
                ..ResolvedMcpAccessServer::default()
            },
            ResolvedMcpAccessServer {
                name: "github".to_string(),
                ..ResolvedMcpAccessServer::default()
            },
        ],
        allowed_tools: vec![ResolvedMcpAccessTool {
            wire_name: "github__search".to_string(),
            severity: ellmgate_gateway_api::mcp::McpToolSeverity::Read,
            ..ResolvedMcpAccessTool::default()
        }],
    };
    assert_eq!(access.server_names(), vec!["github".to_string()]);
    assert!(access.has_server("github"));
    assert!(!access.has_server("secretcorp"));
    assert!(!access.has_server(""));
    assert_eq!(
        access.severity_for("github__search"),
        Some(ellmgate_gateway_api::mcp::McpToolSeverity::Read)
    );
    assert_eq!(access.severity_for("github__delete"), None);
}

#[test]
fn resolved_access_denies_when_the_principal_is_not_active() {
    let access = ResolvedMcpAccess {
        policy_version: "mcp-grant-v1".to_string(),
        policy_source: "mcp_grant".to_string(),
        principal_status: "disabled".to_string(),
        servers: Vec::new(),
        allowed_tools: vec![ResolvedMcpAccessTool {
            wire_name: "github__search".to_string(),
            ..ResolvedMcpAccessTool::default()
        }],
    };
    assert!(!access.allows("github__search"));
}

#[test]
fn resolved_access_deserialises_the_console_decision_shape() {
    let wire = r#"{
        "policyVersion": "mcp-grant-v1",
        "policySource": "mcp_grant",
        "principalStatus": "active",
        "servers": [{
            "mcpServerId": "s1",
            "slug": "github",
            "name": "GitHub",
            "credentialMode": "tenant_shared",
            "allowedTools": ["github__search"],
            "definitionHashes": {"github__search": "abc"},
            "unavailableReason": null
        }],
        "allowedTools": [{
            "mcpServerId": "s1",
            "wireName": "github__search",
            "toolName": "search",
            "definitionHash": "abc",
            "severity": "read"
        }]
    }"#;
    let widened = wire.replacen(
        "\"policySource\"",
        "\"deniedTools\": [], \"policySource\"",
        1,
    );
    assert!(serde_json::from_str::<ResolvedMcpAccess>(&widened).is_err());
    let access: ResolvedMcpAccess = serde_json::from_str(wire).expect("console shape parses");
    assert!(access.allows("github__search"));
    assert!(!access.allows("github__delete"));
    assert_eq!(
        access.approved_definition_hash("github__search"),
        Some("abc")
    );
}
