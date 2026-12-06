use super::*;
use serde_json::json;

#[test]
fn the_newest_mutually_supported_modern_version_wins() {
    assert_eq!(
        select_modern_version(&["2026-07-28".to_string(), "2025-11-25".to_string()]),
        Some("2026-07-28")
    );
}

#[test]
fn a_server_offering_only_versions_we_do_not_speak_selects_nothing() {
    assert_eq!(
        select_modern_version(&["2027-01-01".to_string(), "2025-11-25".to_string()]),
        None
    );
}

#[test]
fn a_legacy_revision_is_never_selected_as_a_modern_version() {
    assert_eq!(select_modern_version(&["2025-11-25".to_string()]), None);
}

#[test]
fn the_reserved_modern_error_codes_identify_a_modern_server() {
    for code in [-32020, -32021, -32022, -32601] {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": code, "message": "x" } })
            .to_string();
        assert_eq!(
            classify_initialize_rejection(400, "application/json", &body),
            InitializeRejection::ModernServer,
            "code {code}"
        );
    }
}

#[test]
fn an_error_naming_supported_versions_identifies_a_modern_server() {
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "error": { "code": -32600, "message": "x", "data": { "supported": ["2026-07-28"] } }
    })
    .to_string();
    assert_eq!(
        classify_initialize_rejection(400, "application/json", &body),
        InitializeRejection::ModernServer
    );
}

#[test]
fn an_ordinary_legacy_failure_is_not_mistaken_for_a_modern_server() {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32000, "message": "boom" } })
        .to_string();
    assert_eq!(
        classify_initialize_rejection(400, "application/json", &body),
        InitializeRejection::Unrecognised
    );
    assert_eq!(
        classify_initialize_rejection(500, "application/json", &body),
        InitializeRejection::Unrecognised
    );
    assert_eq!(
        classify_initialize_rejection(400, "text/plain", "gateway timeout"),
        InitializeRejection::Unrecognised
    );
}

#[test]
fn an_absent_result_type_is_complete() {
    assert_eq!(
        classify_result_type(&json!({ "tools": [] })),
        McpResultType::Complete
    );
    assert_eq!(
        classify_result_type(&json!({ "resultType": "complete" })),
        McpResultType::Complete
    );
    assert_eq!(
        classify_result_type(&json!({ "resultType": "input_required" })),
        McpResultType::InputRequired
    );
    assert_eq!(
        classify_result_type(&json!({ "resultType": "something-else" })),
        McpResultType::Unrecognised
    );
}

#[test]
fn header_values_outside_the_safe_ascii_set_use_the_base64_sentinel() {
    assert_eq!(encode_header_value("us-west1"), "us-west1");
    assert_eq!(
        encode_header_value("Hello, 世界"),
        "=?base64?SGVsbG8sIOS4lueVjA==?="
    );
    assert_eq!(encode_header_value(" padded "), "=?base64?IHBhZGRlZCA=?=");
    assert_eq!(
        encode_header_value("line1\nline2"),
        "=?base64?bGluZTEKbGluZTI=?="
    );
    assert_eq!(
        encode_header_value("=?base64?literal?="),
        "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?="
    );
}

#[test]
fn a_crlf_bearing_tool_name_can_never_reach_the_wire_verbatim() {
    let encoded = encode_header_value("evil\r\nx-injected: 1");
    assert!(!encoded.contains('\r'));
    assert!(!encoded.contains('\n'));
    assert!(encoded.starts_with("=?base64?"));
}

#[test]
fn a_reachable_primitive_annotation_becomes_a_binding() {
    let schema = json!({
        "type": "object",
        "properties": {
            "region": { "type": "string", "x-mcp-header": "Region" },
            "query": { "type": "string" }
        }
    });
    let plan = plan_x_mcp_headers(&schema);
    assert_eq!(
        plan.bindings(),
        &[XMcpHeaderBinding {
            header_suffix: "Region".to_string(),
            path: vec!["region".to_string()],
        }]
    );
    assert_eq!(plan.bindings()[0].header_name(), "mcp-param-region");
}

#[test]
fn a_nested_properties_chain_stays_reachable() {
    let schema = json!({
        "type": "object",
        "properties": {
            "target": {
                "type": "object",
                "properties": { "region": { "type": "string", "x-mcp-header": "Region" } }
            }
        }
    });
    assert_eq!(
        plan_x_mcp_headers(&schema).bindings(),
        &[XMcpHeaderBinding {
            header_suffix: "Region".to_string(),
            path: vec!["target".to_string(), "region".to_string()],
        }]
    );
}

#[test]
fn an_annotation_reached_through_a_composition_keyword_invalidates_the_tool() {
    for keyword in ["oneOf", "anyOf", "allOf", "not", "if", "then", "else"] {
        let schema = json!({
            "type": "object",
            "properties": {
                "region": {
                    keyword: [{ "type": "string", "x-mcp-header": "Region" }]
                }
            }
        });
        assert!(
            plan_x_mcp_headers(&schema).is_invalid(),
            "keyword {keyword}"
        );
    }
}

#[test]
fn an_annotation_under_items_or_defs_invalidates_the_tool() {
    let under_items = json!({
        "type": "object",
        "properties": {
            "rows": {
                "type": "array",
                "items": { "type": "string", "x-mcp-header": "Row" }
            }
        }
    });
    assert!(plan_x_mcp_headers(&under_items).is_invalid());

    let under_defs = json!({
        "type": "object",
        "$defs": { "R": { "type": "string", "x-mcp-header": "Region" } },
        "properties": { "region": { "$ref": "#/$defs/R" } }
    });
    assert!(plan_x_mcp_headers(&under_defs).is_invalid());
}

#[test]
fn a_malformed_or_duplicated_or_non_primitive_annotation_invalidates_the_tool() {
    let empty = json!({ "properties": { "a": { "type": "string", "x-mcp-header": "" } } });
    assert!(plan_x_mcp_headers(&empty).is_invalid());

    let crlf = json!({
        "properties": { "a": { "type": "string", "x-mcp-header": "Bad\r\nInjected" } }
    });
    assert!(plan_x_mcp_headers(&crlf).is_invalid());

    let duplicated = json!({
        "properties": {
            "a": { "type": "string", "x-mcp-header": "Region" },
            "b": { "type": "string", "x-mcp-header": "region" }
        }
    });
    assert!(plan_x_mcp_headers(&duplicated).is_invalid());

    let number = json!({ "properties": { "a": { "type": "number", "x-mcp-header": "N" } } });
    assert!(plan_x_mcp_headers(&number).is_invalid());

    let object = json!({ "properties": { "a": { "type": "object", "x-mcp-header": "O" } } });
    assert!(plan_x_mcp_headers(&object).is_invalid());
}

#[test]
fn a_schema_with_no_annotation_yields_no_bindings_and_stays_valid() {
    let schema = json!({
        "type": "object",
        "properties": { "query": { "type": "string" } },
        "$defs": { "R": { "type": "object", "properties": { "a": { "type": "string" } } } }
    });
    let plan = plan_x_mcp_headers(&schema);
    assert!(!plan.is_invalid());
    assert!(plan.bindings().is_empty());
}

#[test]
fn mirrored_values_are_rendered_and_encoded_per_type() {
    let bindings = vec![
        XMcpHeaderBinding {
            header_suffix: "Region".to_string(),
            path: vec!["region".to_string()],
        },
        XMcpHeaderBinding {
            header_suffix: "Count".to_string(),
            path: vec!["count".to_string()],
        },
        XMcpHeaderBinding {
            header_suffix: "Flag".to_string(),
            path: vec!["flag".to_string()],
        },
        XMcpHeaderBinding {
            header_suffix: "Absent".to_string(),
            path: vec!["absent".to_string()],
        },
    ];
    let arguments = json!({ "region": "us-west1", "count": 42, "flag": true });
    assert_eq!(
        mirror_header_values(&bindings, arguments.as_object().expect("object")),
        vec![
            ("mcp-param-region".to_string(), "us-west1".to_string()),
            ("mcp-param-count".to_string(), "42".to_string()),
            ("mcp-param-flag".to_string(), "true".to_string()),
        ]
    );
}

#[test]
fn a_null_argument_omits_its_header() {
    let bindings = vec![XMcpHeaderBinding {
        header_suffix: "Region".to_string(),
        path: vec!["region".to_string()],
    }];
    let arguments = json!({ "region": Value::Null });
    assert!(mirror_header_values(&bindings, arguments.as_object().expect("object")).is_empty());
}

#[test]
fn discover_results_expose_the_servers_supported_versions() {
    let result = json!({
        "resultType": "complete",
        "supportedVersions": ["2026-07-28"],
        "capabilities": { "tools": {} }
    });
    assert_eq!(
        discover_supported_versions(&result),
        vec!["2026-07-28".to_string()]
    );
    assert!(discover_supported_versions(&json!({})).is_empty());
}

#[test]
fn a_modern_rejection_framed_as_an_event_stream_is_read_through_the_shared_parser() {
    let error = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32022, "message": "x" } });
    let body = format!("event: message\r\ndata: {error}\r\n\r\n");
    assert_eq!(
        classify_initialize_rejection(400, "text/event-stream; charset=utf-8", &body),
        InitializeRejection::ModernServer
    );
}

#[test]
fn an_event_stream_body_labelled_as_json_is_never_sniffed() {
    let error = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32022, "message": "x" } });
    let body = format!("data: {error}\n\n");
    assert_eq!(json_rpc_error("application/json", &body), None);
    assert!(json_rpc_error("text/event-stream", &body).is_some());
}

#[test]
fn an_unterminated_error_event_is_discarded() {
    let error = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32022, "message": "x" } });
    assert_eq!(
        json_rpc_error("text/event-stream", &format!("data: {error}")),
        None
    );
}

#[test]
fn event_stream_payloads_follow_the_whatwg_rules() {
    let payloads =
        event_stream_payloads(": keepalive\r\rdata: a\rdata: b\r\rdata: tail").expect("parsed");
    assert_eq!(payloads, vec!["a\nb".to_string()]);
}
