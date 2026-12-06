mod support;

use ellmgate_engine_config::{LogLevel, LoggingComponent, validate_managed_config};
use serde::Deserialize;
use serde_json::Value;

use support::read_json;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GoldenCase {
    name: String,
    expected_engine_level: Option<LogLevel>,
    config: Value,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Golden {
    cases: Vec<GoldenCase>,
}

fn golden() -> Result<Golden, serde_json::Error> {
    serde_json::from_value(read_json("fixtures/console-logging.golden.json"))
}

#[test]
fn every_console_built_logging_block_parses_in_the_engine_contract() -> Result<(), String> {
    let golden = golden().map_err(|error| error.to_string())?;
    assert!(golden.cases.len() >= 4);
    for case in golden.cases {
        let config = validate_managed_config(&case.config)
            .map_err(|issues| format!("{}: {issues:?}", case.name))?;
        let level = config
            .logging
            .as_ref()
            .map(|logging| logging.level_for(LoggingComponent::Engine));
        assert_eq!(level, case.expected_engine_level, "{}", case.name);
    }
    Ok(())
}

#[test]
fn the_console_carries_the_debug_end_only_with_a_debug_level() -> Result<(), String> {
    let golden = golden().map_err(|error| error.to_string())?;
    for case in golden.cases {
        let config = validate_managed_config(&case.config)
            .map_err(|issues| format!("{}: {issues:?}", case.name))?;
        if let Some(logging) = config.logging
            && logging.debug_until().is_some()
        {
            let components = logging.components.unwrap_or_default();
            let any_debug = std::iter::once(Some(logging.level))
                .chain([
                    components.engine,
                    components.tui,
                    components.desktop,
                    components.vscode,
                    components.netproxy,
                ])
                .any(|level| level == Some(LogLevel::Debug));
            assert!(any_debug, "{}", case.name);
        }
    }
    Ok(())
}
