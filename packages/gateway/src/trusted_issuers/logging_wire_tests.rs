use ellmgate_engine_config::LogLevel;
use serde::Deserialize;
use serde_json::Value;

use super::parse_document;

type TestResult = Result<(), Box<dyn std::error::Error>>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GoldenCase {
    name: String,
    expected_level: Option<LogLevel>,
    expected_debug_until: Option<String>,
    document: Value,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Golden {
    cases: Vec<GoldenCase>,
}

fn golden() -> Result<Golden, serde_json::Error> {
    serde_json::from_str(include_str!("fixtures/console-logging.golden.json"))
}

fn with_logging(logging: Value) -> Result<Vec<u8>, serde_json::Error> {
    let golden = golden()?;
    let mut document = golden
        .cases
        .into_iter()
        .next()
        .map(|case| case.document)
        .unwrap_or_default();
    document["logging"] = logging;
    serde_json::to_vec(&document)
}

#[test]
fn every_console_built_trust_document_parses_with_its_logging_block() -> TestResult {
    let golden = golden()?;
    assert!(golden.cases.len() >= 4);
    for case in golden.cases {
        let bytes = serde_json::to_vec(&case.document)?;
        let parsed = parse_document(&bytes).map_err(|error| format!("{}: {error:?}", case.name))?;
        let level = parsed.logging.as_ref().map(|logging| logging.level);
        let until = parsed
            .logging
            .as_ref()
            .and_then(|logging| logging.debug_until.as_ref())
            .map(|until| until.as_str().to_string());
        assert_eq!(level, case.expected_level, "{}", case.name);
        assert_eq!(until, case.expected_debug_until, "{}", case.name);
    }
    Ok(())
}

#[test]
fn a_logging_block_outside_the_contract_refuses_the_whole_document() -> TestResult {
    for logging in [
        serde_json::json!({ "level": "trace" }),
        serde_json::json!({ "level": "info", "components": { "gateway": "debug" } }),
        serde_json::json!({ "level": "debug", "debugUntil": "2030-01-01T00:00:00+01:00" }),
        serde_json::json!({ "level": "debug", "debugUntil": null }),
        serde_json::json!({ "debugUntil": "2030-01-01T00:00:00.000Z" }),
        Value::Null,
    ] {
        assert!(
            parse_document(&with_logging(logging.clone())?).is_err(),
            "{logging}"
        );
    }
    Ok(())
}
