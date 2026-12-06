use super::*;
use serde_json::json;

fn request_tool(name: &str) -> Value {
    json!({
        "name": name,
        "description": "test tool",
        "request": { "method": "GET", "url": "https://example.com" }
    })
}

fn manifest(tools: Vec<Value>) -> Value {
    json!({
        "apiVersion": API_VERSION,
        "name": "test-plugin",
        "description": "test plugin",
        "tools": tools
    })
}

fn with_request(request: Value) -> Value {
    manifest(vec![
        json!({ "name": "call", "description": "Call", "request": request }),
    ])
}

fn errors_of(value: &Value) -> Vec<String> {
    parse_manifest(value).expect_err("invalid manifest")
}

#[test]
fn a_valid_manifest_parses_into_typed_tools() {
    let parsed = parse_manifest(&manifest(vec![request_tool("lookup")])).expect("valid");
    assert_eq!(parsed.tools.len(), 1);
    assert_eq!(parsed.tools[0].name, "lookup");
    assert!(matches!(parsed.tools[0].kind, ToolKind::Request(_)));
}

#[test]
fn a_wrong_api_version_and_an_empty_tool_list_are_rejected() {
    let errors = errors_of(&json!({
        "apiVersion": "wrong/v1",
        "name": "test-plugin",
        "description": "test plugin",
        "tools": []
    }));
    assert!(errors.iter().any(|error| error.contains("apiVersion")));
    assert!(
        errors
            .iter()
            .any(|error| error.contains("between 1 and 64"))
    );
}

#[test]
fn duplicate_tools_and_multiple_implementations_are_rejected() {
    let mut first = request_tool("lookup");
    first["transform"] = json!({ "output": "{{ result }}" });
    let errors = errors_of(&manifest(vec![first, request_tool("lookup")]));
    assert!(
        errors
            .iter()
            .any(|error| error.contains("duplicate tool name"))
    );
    assert!(errors.iter().any(|error| error.contains("exactly one")));
}

#[test]
fn a_tool_with_no_implementation_is_rejected() {
    let errors = errors_of(&manifest(vec![
        json!({ "name": "empty", "description": "d" }),
    ]));
    assert!(errors.iter().any(|error| error.contains("exactly one")));
}

#[test]
fn names_must_be_lowercase_identifiers() {
    let mut value = manifest(vec![request_tool("Lookup")]);
    value["name"] = json!("Test Plugin");
    let errors = errors_of(&value);
    assert!(errors.iter().any(|error| error.starts_with("name:")));
    assert!(errors.iter().any(|error| error.starts_with("tools.0.name")));
}

#[test]
fn request_limits_match_the_platform_contract() {
    assert!(
        parse_manifest(&with_request(json!({
            "method": "POST",
            "url": "https://api.example.com",
            "timeoutMs": 120000,
            "retry": { "attempts": 5, "backoffMs": 10000 }
        })))
        .is_ok()
    );
    for request in [
        json!({ "method": "TRACE", "url": "https://api.example.com" }),
        json!({ "method": "GET", "url": "https://api.example.com", "retry": { "attempts": 6 } }),
        json!({ "method": "GET", "url": "https://api.example.com", "retry": { "attempts": 2, "backoffMs": 10001 } }),
        json!({ "method": "GET", "url": "https://api.example.com", "timeoutMs": 0 }),
        json!({ "method": "GET", "url": "https://api.example.com", "timeoutMs": 120001 }),
    ] {
        assert!(
            parse_manifest(&with_request(request.clone())).is_err(),
            "{request}"
        );
    }
}

#[test]
fn a_retry_idempotency_header_must_be_a_safe_header_name() {
    let with_header = |header: Value| {
        with_request(json!({
            "method": "POST",
            "url": "https://api.example.com",
            "retry": { "attempts": 2, "idempotencyHeader": header }
        }))
    };
    let parsed = parse_manifest(&with_header(json!("Idempotency-Key"))).expect("valid");
    let ToolKind::Request(request) = &parsed.tools[0].kind else {
        panic!("request tool");
    };
    assert_eq!(
        request
            .retry
            .as_ref()
            .and_then(|retry| retry.idempotency_header.as_deref()),
        Some("Idempotency-Key")
    );
    for bad in [
        json!("Authorization"),
        json!("Bad Header"),
        json!(""),
        json!(7),
    ] {
        assert!(parse_manifest(&with_header(bad.clone())).is_err(), "{bad}");
    }
}

#[test]
fn duplicate_step_ids_and_empty_auth_are_rejected() {
    let errors = errors_of(&json!({
        "apiVersion": API_VERSION,
        "name": "example",
        "description": "Example",
        "auth": { "scheme": "bearer", "token": "" },
        "tools": [{
            "name": "call", "description": "Call",
            "steps": [
                { "id": "same", "request": { "method": "GET", "url": "https://api.example.com/one" } },
                { "id": "same", "request": { "method": "GET", "url": "https://api.example.com/two" } }
            ]
        }]
    }));
    assert!(errors.iter().any(|error| error.starts_with("auth:")));
    assert!(
        errors
            .iter()
            .any(|error| error.contains("invalid or duplicate"))
    );
}

#[test]
fn input_parameters_and_config_must_be_scalar_and_well_formed() {
    let errors = errors_of(&json!({
        "apiVersion": API_VERSION,
        "name": "example",
        "description": "Example",
        "config": { "nested": { "no": true } },
        "tools": [{
            "name": "call", "description": "Call",
            "input": { "q": { "type": "string", "enum": [] } },
            "transform": { "output": "x" }
        }]
    }));
    assert!(errors.iter().any(|error| error.starts_with("config:")));
    assert!(errors.iter().any(|error| error.contains("tools.0.input.q")));
    assert!(parse_manifest(&json!({
        "apiVersion": API_VERSION,
        "name": "example",
        "description": "Example",
        "tools": [{ "name": "call", "description": "Call", "input": { "q": { "type": "array" } }, "transform": { "output": "x" } }]
    }))
    .is_err());
}

#[test]
fn an_unknown_auth_scheme_or_key_location_is_rejected() {
    for auth in [
        json!({ "scheme": "digest", "token": "x" }),
        json!({ "scheme": "api_key", "name": "k", "value": "v", "in": "cookie" }),
    ] {
        let mut value = manifest(vec![request_tool("lookup")]);
        value["auth"] = auth.clone();
        assert!(parse_manifest(&value).is_err(), "{auth}");
    }
}

#[test]
fn manifest_fields_are_camel_case_and_unknown_fields_are_refused() {
    let parsed = parse_manifest(&manifest(vec![json!({
        "name": "call",
        "description": "Call",
        "request": {
            "method": "POST",
            "url": "https://api.example.com",
            "timeoutMs": 500,
            "retry": { "attempts": 2, "backoffMs": 100, "idempotencyHeader": "Idempotency-Key" }
        },
        "response": { "whenOk": "ok", "whenError": "failed" }
    })]))
    .expect("camelCase manifest parses");
    let ToolKind::Request(request) = &parsed.tools[0].kind else {
        panic!("request tool");
    };
    assert_eq!(request.timeout_ms, Some(500));
    assert_eq!(
        parsed.tools[0]
            .response
            .as_ref()
            .and_then(|mapping| mapping.when_ok.as_deref()),
        Some("ok")
    );

    for request in [
        json!({ "method": "GET", "url": "https://api.example.com", "timeout_ms": 500 }),
        json!({ "method": "GET", "url": "https://api.example.com", "retry": { "attempts": 2, "backoff_ms": 1 } }),
        json!({ "method": "GET", "url": "https://api.example.com", "retry": { "attempts": 2, "idempotency_header": "Idempotency-Key" } }),
        json!({ "method": "GET", "url": "https://api.example.com", "verb": "GET" }),
    ] {
        assert!(
            parse_manifest(&with_request(request.clone())).is_err(),
            "{request}"
        );
    }
    for tool in [
        json!({ "name": "call", "description": "Call", "request": { "method": "GET", "url": "https://a.example" }, "response": { "when_ok": "x" } }),
        json!({ "name": "call", "description": "Call", "transform": { "output": "x", "extra": 1 } }),
        json!({ "name": "call", "description": "Call", "steps": [{ "id": "a", "request": { "method": "GET", "url": "https://a.example" }, "name": "x" }] }),
        json!({ "name": "call", "description": "Call", "request": { "method": "GET", "url": "https://a.example" }, "extra": true }),
    ] {
        assert!(
            parse_manifest(&manifest(vec![tool.clone()])).is_err(),
            "{tool}"
        );
    }
    let mut extra_top_level = manifest(vec![request_tool("lookup")]);
    extra_top_level["allowed_hosts"] = json!(["api.example.com"]);
    assert!(parse_manifest(&extra_top_level).is_err());
}

#[test]
fn a_manifest_document_serialises_back_to_its_source() {
    let source = serde_json::json!({
        "apiVersion": "ellmgate.plugin/v1",
        "name": "weather",
        "description": "Weather lookups",
        "version": "1",
        "allowedHosts": ["api.example.test"],
        "tools": [{
            "name": "forecast",
            "description": "Fetch a forecast",
            "input": { "city": { "type": "string", "required": true } },
            "request": {
                "method": "GET",
                "url": "https://api.example.test/forecast",
                "query": { "city": "{{input.city}}" },
                "retry": { "attempts": 2, "backoffMs": 100 }
            },
            "response": { "whenOk": "{{response.body}}" }
        }]
    });
    let document: ManifestDocument = serde_json::from_value(source.clone()).expect("parses");
    assert_eq!(serde_json::to_value(&document).expect("serialises"), source);
}
