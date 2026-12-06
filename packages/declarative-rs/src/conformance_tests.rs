use crate::fields::ResponseHeaders;
use crate::input::validate_args;
use crate::manifest::{InputParam, Method, ResponseMapping, RetryPolicy, ToolKind};
use crate::request::{build_request, make_context};
use crate::response::{UpstreamResponse, map_response};
use crate::retry::{NOMINAL_JITTER_PERMILLE, RetryOutcome, WaitInput, retry_wait_ms};
use crate::template::{RenderMode, render_string};
use crate::validate::parse_manifest;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

const FIXTURES: &str =
    include_str!("../../platform-core/src/plugins/declarative/conformance/fixtures.json");

fn mode_from(value: &str) -> RenderMode {
    match value {
        "url" => RenderMode::Url,
        "header" => RenderMode::Header,
        _ => RenderMode::Text,
    }
}

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case[key].as_str().expect("fixture string")
}

fn headers_of(value: &Value) -> ResponseHeaders {
    ResponseHeaders::from_field_lines(
        value
            .as_object()
            .into_iter()
            .flatten()
            .map(|(name, value)| (name.clone(), value.as_str().unwrap_or_default().to_string())),
    )
}

fn template_case(case: &Value, name: &str) {
    let out = render_string(
        text(case, "template"),
        &case["context"],
        mode_from(text(case, "mode")),
    )
    .expect("template renders");
    assert_eq!(out, text(case, "output"), "template case: {name}");
}

fn validate_case(case: &Value, name: &str) {
    let input: BTreeMap<String, InputParam> =
        serde_json::from_value(case["input"].clone()).expect("input spec");
    let args = case["args"].as_object().cloned().unwrap_or_default();
    let result = validate_args(&input, &args);
    assert_eq!(
        Some(result.ok),
        case["ok"].as_bool(),
        "validate case: {name}"
    );
    if let Some(expected) = case.get("values").and_then(Value::as_object) {
        assert_eq!(&result.values, expected, "validate values: {name}");
    }
}

fn request_case(case: &Value, name: &str) {
    let manifest = parse_manifest(&case["manifest"]).expect("manifest");
    let tool = manifest
        .tools
        .iter()
        .find(|tool| tool.name == text(case, "tool"))
        .expect("tool");
    let ToolKind::Request(request) = &tool.kind else {
        panic!("request tool: {name}");
    };
    let args = case["args"].as_object().cloned().unwrap_or_default();
    let validated = validate_args(&tool.input, &args);
    assert!(validated.ok, "request args valid: {name}");
    let secrets = case["secrets"].as_object().cloned().unwrap_or_default();
    let context = make_context(validated.values, &manifest.config, &secrets);
    let rendered =
        build_request(request, &context, manifest.auth.as_ref()).expect("render request");
    let expect = &case["expect"];
    assert_eq!(
        rendered.method.as_str(),
        text(expect, "method"),
        "method: {name}"
    );
    assert_eq!(rendered.url, text(expect, "url"), "url: {name}");
    let headers: Map<String, Value> = rendered
        .headers
        .iter()
        .map(|(key, value)| (key.clone(), Value::String(value.clone())))
        .collect();
    let expected_headers = expect["headers"].as_object().cloned().unwrap_or_default();
    assert_eq!(headers, expected_headers, "headers: {name}");
    if let Some(expected_body) = expect.get("body").filter(|body| !body.is_null()) {
        let actual: Value =
            serde_json::from_str(rendered.body.as_deref().unwrap_or("null")).expect("body json");
        assert_eq!(&actual, expected_body, "body: {name}");
    }
}

fn response_case(case: &Value, name: &str) {
    let mapping: Option<ResponseMapping> =
        serde_json::from_value(case["mapping"].clone()).expect("mapping");
    let upstream = UpstreamResponse {
        status: u16::try_from(case["upstream"]["status"].as_u64().unwrap_or(0)).unwrap_or(0),
        headers: headers_of(&case["upstream"]["headers"]),
        body: case["upstream"]["body"].clone(),
    };
    let out = map_response(mapping.as_ref(), &upstream, &case["context"]);
    assert_eq!(out, text(case, "output"), "response case: {name}");
}

fn retry_case(case: &Value, name: &str) {
    let policy: Option<RetryPolicy> = case["request"]
        .get("retry")
        .map(|retry| serde_json::from_value(retry.clone()).expect("retry policy"));
    let method: Method = serde_json::from_value(case["request"]["method"].clone()).expect("method");
    let headers = headers_of(&case["outcome"]["headers"]);
    let outcome = if case["outcome"]["error"].as_bool() == Some(true) {
        RetryOutcome::TransportError
    } else {
        RetryOutcome::Response {
            status: u16::try_from(case["outcome"]["status"].as_u64().unwrap_or(0)).unwrap_or(0),
            headers: &headers,
        }
    };
    let input = WaitInput {
        method,
        policy: policy.as_ref(),
        attempt: u32::try_from(case["attempt"].as_u64().unwrap_or(0)).unwrap_or(0),
        now_ms: case["now_ms"].as_i64().unwrap_or(0),
        jitter_permille: NOMINAL_JITTER_PERMILLE,
    };
    let wait = retry_wait_ms(&input, &outcome);
    assert_eq!(wait, case["wait_ms"].as_u64(), "retry case: {name}");
}

#[test]
fn matches_the_typescript_reference_fixtures() {
    let cases: Vec<Value> = serde_json::from_str(FIXTURES).expect("fixtures json");
    for case in &cases {
        let name = case["name"].as_str().unwrap_or("");
        match text(case, "kind") {
            "template" => template_case(case, name),
            "validate" => validate_case(case, name),
            "request" => request_case(case, name),
            "response" => response_case(case, name),
            "retry" => retry_case(case, name),
            other => panic!("unknown fixture kind {other}"),
        }
    }
    assert!(
        cases.len() >= 36,
        "expected every fixture, found {}",
        cases.len()
    );
}
