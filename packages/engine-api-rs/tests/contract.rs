mod support;

use std::path::{Path, PathBuf};

use ellmgate_engine_api::events::EngineEvent;
use ellmgate_engine_api::handshake::{ClientIdentity, HandshakeRefusal, evaluate_client};
use ellmgate_engine_api::version::EngineVersionInfo;
use serde_json::Value;
use support::{check_fixtures, load_fixtures};

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn local_fixtures_round_trip_unchanged() {
    let fixtures = load_fixtures(&crate_dir().join("tests").join("fixtures"));
    assert!(fixtures.len() >= 80, "expected the local golden set");
    let failures = check_fixtures(&fixtures);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn contract_fixtures_round_trip_unchanged_when_present() {
    let dir = crate_dir()
        .join("..")
        .join("sdk")
        .join("contract")
        .join("v1")
        .join("fixtures");
    let fixtures = load_fixtures(&dir);
    assert!(
        !dir.exists() || !fixtures.is_empty(),
        "contract fixture folder is empty"
    );
    let failures = check_fixtures(&fixtures);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn every_block_type_has_a_local_fixture() {
    let fixtures = load_fixtures(&crate_dir().join("tests").join("fixtures"));
    let missing: Vec<&str> = ellmgate_engine_api::block::MessageBlock::TYPES
        .iter()
        .copied()
        .filter(|kind| {
            !fixtures
                .iter()
                .any(|fixture| fixture.value.get("type").and_then(|v| v.as_str()) == Some(kind))
        })
        .collect();
    assert!(missing.is_empty(), "no fixture for {missing:?}");
}

#[test]
fn every_tool_status_has_a_local_fixture() {
    let fixtures = load_fixtures(&crate_dir().join("tests").join("fixtures"));
    let statuses: Vec<String> = fixtures
        .iter()
        .filter_map(|fixture| fixture.value.pointer("/progress/status"))
        .filter_map(|status| status.as_str().map(str::to_string))
        .collect();
    for expected in ["queued", "running", "succeeded", "failed"] {
        assert!(
            statuses.iter().any(|status| status == expected),
            "{expected}"
        );
    }
}

#[test]
fn schema_table_has_unique_names() {
    let mut names = support::SCHEMAS.to_vec();
    names.sort_unstable();
    let before = names.len();
    names.dedup();
    assert_eq!(before, names.len());
}

fn contract() -> Option<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sdk")
        .join("openapi.v1.json");
    let text = std::fs::read_to_string(path).ok()?;
    Some(
        serde_json::from_str(&text)
            .unwrap_or_else(|error| panic!("openapi.v1.json is not JSON: {error}")),
    )
}

fn schema_names(spec: &Value) -> Vec<String> {
    spec.pointer("/components/schemas")
        .and_then(Value::as_object)
        .map(|schemas| schemas.keys().cloned().collect())
        .unwrap_or_default()
}

#[test]
fn every_contract_schema_has_a_dto() {
    let Some(spec) = contract() else {
        return;
    };
    let missing: Vec<String> = schema_names(&spec)
        .into_iter()
        .filter(|name| !support::SCHEMAS.contains(&name.as_str()))
        .collect();
    assert!(missing.is_empty(), "schemas without a DTO: {missing:?}");
}

#[test]
fn every_dto_entry_names_a_contract_schema() {
    let Some(spec) = contract() else {
        return;
    };
    let names = schema_names(&spec);
    let stale: Vec<&str> = support::SCHEMAS
        .iter()
        .copied()
        .filter(|entry| !names.iter().any(|name| name == entry))
        .collect();
    assert!(stale.is_empty(), "DTO entries with no schema: {stale:?}");
}

#[test]
fn event_names_equal_the_contract_enum() {
    let Some(spec) = contract() else {
        return;
    };
    let declared: Vec<String> = spec
        .pointer("/components/schemas/EngineEventName/enum")
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut expected = declared.clone();
    expected.sort_unstable();
    let mut actual: Vec<String> = EngineEvent::NAMES
        .iter()
        .map(|name| name.to_string())
        .collect();
    actual.sort_unstable();
    assert_eq!(actual, expected);
}

#[test]
fn api_revision_matches_the_contract() {
    let Some(spec) = contract() else {
        return;
    };
    assert_eq!(
        spec.pointer("/info/x-ellmgate-api-revision")
            .and_then(Value::as_u64),
        Some(1)
    );
    assert_eq!(
        spec.pointer("/info/version").and_then(Value::as_str),
        Some("1")
    );
}

#[test]
fn block_types_equal_the_contract_union() {
    let Some(spec) = contract() else {
        return;
    };
    let schemas = spec
        .pointer("/components/schemas")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut declared: Vec<String> = spec
        .pointer("/components/schemas/MessageBlock/oneOf")
        .and_then(Value::as_array)
        .map(|variants| {
            variants
                .iter()
                .filter_map(|variant| variant.get("$ref").and_then(Value::as_str))
                .filter_map(|reference| reference.rsplit('/').next())
                .filter_map(|name| schemas.get(name))
                .filter_map(|schema| schema.pointer("/properties/type/const"))
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    declared.sort_unstable();
    let mut actual: Vec<String> = ellmgate_engine_api::block::MessageBlock::TYPES
        .iter()
        .map(|kind| kind.to_string())
        .collect();
    actual.sort_unstable();
    assert_eq!(actual, declared);
}

fn sdk_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sdk")
}

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("{} is unreadable: {error}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|error| panic!("{} is not JSON: {error}", path.display()))
}

fn ref_name(schema: Option<&Value>) -> Option<String> {
    schema
        .and_then(|schema| schema.get("$ref"))
        .and_then(Value::as_str)
        .and_then(|reference| reference.rsplit('/').next())
        .map(str::to_string)
}

fn find_operation<'a>(spec: &'a Value, operation_id: &str) -> Option<&'a Value> {
    spec.get("paths")?
        .as_object()?
        .values()
        .filter_map(Value::as_object)
        .flat_map(|methods| methods.values())
        .find(|operation| {
            operation.get("operationId").and_then(Value::as_str) == Some(operation_id)
        })
}

fn request_schema(operation: &Value) -> Option<BodySchema> {
    ref_name(operation.pointer("/requestBody/content/application~1json/schema")).map(named)
}

struct BodySchema {
    name: String,
    enveloped: bool,
}

fn named(name: String) -> BodySchema {
    BodySchema {
        name,
        enveloped: false,
    }
}

fn body_schema(schema: Option<&Value>) -> Option<BodySchema> {
    let schema = schema?;
    if let Some(name) = ref_name(Some(schema)) {
        return Some(named(name));
    }
    ref_name(schema.pointer("/properties/data")).map(|name| BodySchema {
        name,
        enveloped: true,
    })
}

fn response_schema(operation: &Value, status: u64) -> Option<BodySchema> {
    let responses = operation.get("responses")?;
    let class = format!("{}XX", status / 100);
    let response = responses
        .get(status.to_string())
        .or_else(|| responses.get(&class))
        .or_else(|| responses.get("default"))?;
    if ref_name(Some(response)).as_deref() == Some("Error") {
        return Some(named("ErrorResponse".to_string()));
    }
    let content = response.get("content")?;
    body_schema(
        content
            .pointer("/application~1json/schema")
            .or_else(|| content.pointer("/text~1event-stream/schema")),
    )
}

fn enveloped_body<'a>(
    label: &str,
    schema: &BodySchema,
    body: &'a Value,
) -> Result<&'a Value, String> {
    if !schema.enveloped {
        return Ok(body);
    }
    match body.as_object() {
        Some(object) if object.len() == 1 => object
            .get("data")
            .ok_or_else(|| format!("{label}: success body is not {{\"data\": ...}}")),
        _ => Err(format!("{label}: success body is not {{\"data\": ...}}")),
    }
}

fn check_body(label: &str, schema: Option<BodySchema>, body: Option<&Value>) -> Option<String> {
    let body = body?;
    let Some(schema) = schema else {
        return Some(format!("{label}: body has no named schema"));
    };
    let body = match enveloped_body(label, &schema, body) {
        Ok(body) => body,
        Err(problem) => return Some(problem),
    };
    let schema = schema.name;
    match support::round_trip(&schema, body) {
        None => Some(format!("{label}: no DTO for {schema}")),
        Some(Err(error)) => Some(format!("{label}: {schema}: {error}")),
        Some(Ok(output)) if !support::same_json(&output, body) => Some(format!(
            "{label}: {schema} round trip changed the body to {output}"
        )),
        Some(Ok(_)) => None,
    }
}

fn handshake_refusal(exchange: &Value) -> bool {
    exchange
        .pointer("/response/body/error/code")
        .and_then(Value::as_str)
        .is_some_and(|code| HandshakeRefusal::from_code(code).is_some())
}

fn location_problem(
    label: &str,
    operation: &Value,
    exchange: &Value,
    status: u64,
) -> Option<String> {
    if status != 201 {
        return None;
    }
    let declared = operation
        .pointer("/responses/201/headers/Location/$ref")
        .and_then(Value::as_str)
        == Some("#/components/headers/Location");
    let sent = exchange
        .pointer("/response/headers/location")
        .and_then(Value::as_str)
        .is_some_and(|location| location.starts_with("/api/v1/"));
    match (declared, sent) {
        (true, true) => None,
        (false, _) => Some(format!("{label}: the 201 reply does not declare Location")),
        (true, false) => Some(format!("{label}: the 201 exchange carries no Location")),
    }
}

fn check_exchange(spec: &Value, path: &Path) -> Vec<String> {
    let exchange = read_json(path);
    let label = path.display().to_string();
    let Some(operation_id) = exchange.get("operationId").and_then(Value::as_str) else {
        return vec![format!("{label}: no operationId")];
    };
    let Some(operation) = find_operation(spec, operation_id) else {
        return vec![format!("{label}: unknown operation {operation_id}")];
    };
    let status = exchange
        .pointer("/response/status")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let client = exchange
        .pointer("/request/headers/x-ellmgate-client")
        .and_then(Value::as_str);
    let client_problem = match client {
        Some(header)
            if ClientIdentity::parse(header).is_none() && !handshake_refusal(&exchange) =>
        {
            Some(format!("{label}: client header {header:?} does not parse"))
        }
        _ => None,
    };
    [
        client_problem,
        location_problem(&label, operation, &exchange, status),
        check_body(
            &format!("{label} request"),
            request_schema(operation),
            exchange.pointer("/request/body"),
        ),
        check_body(
            &format!("{label} response"),
            response_schema(operation, status),
            exchange.pointer("/response/body"),
        ),
    ]
    .into_iter()
    .flatten()
    .collect()
}

#[test]
fn recorded_exchanges_round_trip_through_the_dtos() {
    let spec_path = sdk_dir().join("openapi.v1.json");
    let dir = sdk_dir().join("contract").join("v1").join("exchanges");
    if !spec_path.exists() || !dir.exists() {
        return;
    }
    let spec = read_json(&spec_path);
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
                .collect()
        })
        .unwrap_or_default();
    paths.sort();
    assert!(!paths.is_empty(), "exchange folder is empty");
    let failures: Vec<String> = paths
        .iter()
        .flat_map(|path| check_exchange(&spec, path))
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn handshake_decisions_match_the_recorded_refusals() {
    let dir = sdk_dir().join("contract").join("v1").join("exchanges");
    let stable = dir.join("getSystemVersion.stable.json");
    if !stable.exists() {
        return;
    }
    let engine: EngineVersionInfo = serde_json::from_value(
        read_json(&stable)
            .pointer("/response/body/data")
            .cloned()
            .unwrap_or_default(),
    )
    .unwrap_or_else(|error| panic!("stable version body: {error}"));
    let names = [
        "getSystemVersion.stable.json",
        "getSystemVersion.client-api-unsupported.json",
        "getSystemVersion.client-too-new.json",
    ];
    for name in names {
        let exchange = read_json(&dir.join(name));
        let header = exchange
            .pointer("/request/headers/x-ellmgate-client")
            .and_then(Value::as_str);
        let expected = exchange
            .pointer("/response/body/error/code")
            .and_then(Value::as_str);
        let actual = evaluate_client(&engine, header)
            .err()
            .map(|refusal| refusal.code());
        assert_eq!(actual, expected, "{name}");
        if let Err(refusal) = evaluate_client(&engine, header) {
            let body = exchange
                .pointer("/response/body")
                .cloned()
                .unwrap_or_default();
            assert_eq!(
                serde_json::to_value(refusal.to_error_response()).unwrap_or_default(),
                body,
                "{name}"
            );
        }
    }
}
