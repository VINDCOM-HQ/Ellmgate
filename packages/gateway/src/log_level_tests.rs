use ellmgate_engine_config::{DebugUntil, LogLevel};
use ellmgate_platform_log::{Applied, ManagedLevel};

use super::*;

fn wire(level: LogLevel, debug_until: Option<&str>) -> Result<WireLogging, String> {
    Ok(WireLogging {
        level,
        debug_until: debug_until
            .map(|text| DebugUntil::try_from(text.to_string()))
            .transpose()?,
    })
}

#[test]
fn rust_log_then_the_configured_level_bootstrap_the_gateway() {
    assert_eq!(bootstrap_directive(Some("warn"), "debug"), "warn");
    assert_eq!(bootstrap_directive(None, "debug"), "debug");
    assert_eq!(bootstrap_directive(Some(""), "error"), "error");
    assert_eq!(bootstrap_directive(Some("[[["), "error"), "error");
    assert_eq!(bootstrap_directive(None, "[[["), "info");
}

#[test]
fn a_trust_document_level_wins_and_its_absence_restores_the_bootstrap() -> Result<(), String> {
    let (_filter, handle) = ellmgate_platform_log::reloadable_filter("warn", true);
    assert_eq!(
        apply_trusted(&handle, Some(&wire(LogLevel::Debug, None)?)),
        Applied::Level(ManagedLevel::Debug)
    );
    assert_eq!(handle.applied(), Some(ManagedLevel::Debug));
    assert_eq!(apply_trusted(&handle, None), Applied::Bootstrap);
    assert_eq!(handle.applied(), None);
    assert_eq!(handle.bootstrap_directive().as_deref(), Some("warn"));
    Ok(())
}

#[test]
fn an_ended_debug_window_from_the_console_applies_info() -> Result<(), String> {
    let (_filter, handle) = ellmgate_platform_log::reloadable_filter("info", true);
    let ended = wire(LogLevel::Debug, Some("2020-01-01T00:00:00.000Z"))?;
    assert_eq!(
        apply_trusted(&handle, Some(&ended)),
        Applied::Level(ManagedLevel::Info)
    );
    let open = wire(LogLevel::Debug, Some("2999-01-01T00:00:00Z"))?;
    assert_eq!(
        managed_logging(&open).effective_at(std::time::SystemTime::now()),
        ManagedLevel::Debug
    );
    Ok(())
}
