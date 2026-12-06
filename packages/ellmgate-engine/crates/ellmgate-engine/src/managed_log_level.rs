use std::sync::RwLock;
use std::time::{Duration, SystemTime};

use ellmgate_engine_config::{LogLevel, LoggingComponent, ManagedLogging};
use ellmgate_platform_log::ManagedLevel;
use serde_json::Value;

pub(crate) const LOGGING_KEY: &str = "logging";

static DELIVERED: RwLock<Option<ManagedLogging>> = RwLock::new(None);

const fn managed_level(level: LogLevel) -> ManagedLevel {
    match level {
        LogLevel::Error => ManagedLevel::Error,
        LogLevel::Warn => ManagedLevel::Warn,
        LogLevel::Info => ManagedLevel::Info,
        LogLevel::Debug => ManagedLevel::Debug,
    }
}

pub(crate) fn from_runtime(config: &Value) -> Option<ManagedLogging> {
    config
        .get(LOGGING_KEY)
        .and_then(|logging| serde_json::from_value(logging.clone()).ok())
}

pub(crate) fn for_component(
    logging: &ManagedLogging,
    component: LoggingComponent,
) -> ellmgate_platform_log::ManagedLogging {
    ellmgate_platform_log::ManagedLogging {
        level: managed_level(logging.level_for(component)),
        debug_until: logging
            .debug_until()
            .and_then(ellmgate_platform_log::parse_utc_timestamp),
    }
}

fn remember(logging: Option<&ManagedLogging>) {
    match DELIVERED.write() {
        Ok(mut slot) => *slot = logging.cloned(),
        Err(poisoned) => *poisoned.into_inner() = logging.cloned(),
    }
}

fn delivered() -> Option<ManagedLogging> {
    match DELIVERED.read() {
        Ok(slot) => slot.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

fn engine_now() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_millis(crate::clock::now_ms())
}

pub(crate) fn apply(logging: Option<&ManagedLogging>) -> ellmgate_platform_log::Applied {
    remember(logging);
    ellmgate_platform_log::active_level().apply_at(
        logging.map(|logging| for_component(logging, LoggingComponent::Engine)),
        engine_now(),
    )
}

pub(crate) fn apply_from_cache() -> ellmgate_platform_log::Applied {
    let config = crate::config_get::managed_runtime_config();
    apply(from_runtime(&config).as_ref())
}

pub(crate) fn netproxy_level_at(
    logging: Option<&ManagedLogging>,
    now: SystemTime,
) -> Option<ManagedLevel> {
    logging.map(|logging| for_component(logging, LoggingComponent::Netproxy).effective_at(now))
}

pub(crate) fn netproxy_args() -> Vec<String> {
    netproxy_level_at(delivered().as_ref(), engine_now())
        .map(|level| vec!["--log-level".to_string(), level.as_str().to_string()])
        .unwrap_or_default()
}

pub(crate) fn effective(config: &Value) -> Option<ellmgate_engine_api::settings::ManagedLogging> {
    from_runtime(config)
        .and_then(|logging| serde_json::to_value(logging).ok())
        .and_then(|value| serde_json::from_value(value).ok())
}

pub(crate) fn in_effect() -> String {
    ellmgate_platform_log::active_level()
        .in_effect()
        .unwrap_or_else(|| ManagedLevel::Info.as_str().to_string())
}

#[cfg(test)]
#[path = "managed_log_level_tests.rs"]
mod tests;
