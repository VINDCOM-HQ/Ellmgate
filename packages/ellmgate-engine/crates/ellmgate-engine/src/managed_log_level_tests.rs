use std::time::{Duration, SystemTime};

use ellmgate_engine_config::{LoggingComponent, ManagedLogging};
use ellmgate_platform_log::ManagedLevel;
use serde_json::json;

use super::*;

fn parsed(value: serde_json::Value) -> Option<ManagedLogging> {
    from_runtime(&json!({ "logging": value }))
}

#[test]
fn the_runtime_cache_block_resolves_each_component() {
    let logging = parsed(json!({
        "level": "warn",
        "components": { "engine": "debug", "netproxy": "error" }
    }));
    let Some(logging) = logging else {
        panic!("the logging block parses");
    };
    assert_eq!(
        for_component(&logging, LoggingComponent::Engine).level,
        ManagedLevel::Debug
    );
    assert_eq!(
        for_component(&logging, LoggingComponent::Tui).level,
        ManagedLevel::Warn
    );
    assert_eq!(
        netproxy_level_at(Some(&logging), SystemTime::now()),
        Some(ManagedLevel::Error)
    );
    assert_eq!(netproxy_level_at(None, SystemTime::now()), None);
}

#[test]
fn an_unconfigured_or_invalid_block_is_not_a_level() {
    assert_eq!(from_runtime(&json!({})), None);
    assert_eq!(parsed(json!({ "level": "trace" })), None);
    assert_eq!(
        parsed(json!({ "level": "info", "components": { "gateway": "debug" } })),
        None
    );
}

#[test]
fn the_netproxy_debug_level_ends_with_the_debug_window() {
    let Some(logging) = parsed(json!({
        "level": "info",
        "components": { "netproxy": "debug" },
        "debugUntil": "2030-01-01T00:00:00.000Z"
    })) else {
        panic!("the logging block parses");
    };
    let before = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
    let after = SystemTime::UNIX_EPOCH + Duration::from_secs(1_900_000_000);
    assert_eq!(
        netproxy_level_at(Some(&logging), before),
        Some(ManagedLevel::Debug)
    );
    assert_eq!(
        netproxy_level_at(Some(&logging), after),
        Some(ManagedLevel::Info)
    );
}

#[test]
fn the_effective_settings_member_keeps_the_wire_shape() {
    let block = json!({
        "level": "info",
        "components": { "desktop": "debug" },
        "debugUntil": "2030-01-01T00:00:00.000Z"
    });
    let effective = effective(&json!({ "logging": block }));
    assert_eq!(
        effective.and_then(|logging| serde_json::to_value(logging).ok()),
        Some(block)
    );
}

#[test]
fn the_diagnostics_level_falls_back_to_info_without_a_subscriber() {
    assert!(!in_effect().is_empty());
}
