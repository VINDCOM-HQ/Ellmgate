use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Error,
    Warn,
    Info,
    Debug,
}

impl LogLevel {
    pub const ALL: [&'static str; 4] = ["error", "warn", "info", "debug"];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoggingComponent {
    Engine,
    Tui,
    Desktop,
    Vscode,
    Netproxy,
}

impl LoggingComponent {
    pub const ALL: [&'static str; 5] = ["engine", "tui", "desktop", "vscode", "netproxy"];
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoggingComponents {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tui: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vscode: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub netproxy: Option<LogLevel>,
}

impl LoggingComponents {
    #[must_use]
    pub const fn get(&self, component: LoggingComponent) -> Option<LogLevel> {
        match component {
            LoggingComponent::Engine => self.engine,
            LoggingComponent::Tui => self.tui,
            LoggingComponent::Desktop => self.desktop,
            LoggingComponent::Vscode => self.vscode,
            LoggingComponent::Netproxy => self.netproxy,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct DebugUntil(String);

fn utc_timestamp() -> Option<&'static Regex> {
    static PATTERN: OnceLock<Option<Regex>> = OnceLock::new();
    PATTERN
        .get_or_init(|| Regex::new(DebugUntil::PATTERN).ok())
        .as_ref()
}

impl DebugUntil {
    pub const PATTERN: &'static str =
        r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$";

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for DebugUntil {
    type Error = String;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if utc_timestamp().is_some_and(|pattern| pattern.is_match(&value)) {
            Ok(Self(value))
        } else {
            Err("debugUntil must be a UTC ISO 8601 timestamp".to_string())
        }
    }
}

impl From<DebugUntil> for String {
    fn from(value: DebugUntil) -> Self {
        value.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedLogging {
    pub level: LogLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub components: Option<LoggingComponents>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub debug_until: Option<DebugUntil>,
}

impl ManagedLogging {
    #[must_use]
    pub fn level_for(&self, component: LoggingComponent) -> LogLevel {
        self.components
            .and_then(|components| components.get(component))
            .unwrap_or(self.level)
    }

    #[must_use]
    pub fn debug_until(&self) -> Option<&str> {
        self.debug_until.as_ref().map(DebugUntil::as_str)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_component_override_wins_over_the_default() -> Result<(), serde_json::Error> {
        let logging: ManagedLogging = serde_json::from_str(
            r#"{"level":"warn","components":{"engine":"debug","netproxy":"error"}}"#,
        )?;
        assert_eq!(logging.level_for(LoggingComponent::Engine), LogLevel::Debug);
        assert_eq!(
            logging.level_for(LoggingComponent::Netproxy),
            LogLevel::Error
        );
        assert_eq!(logging.level_for(LoggingComponent::Tui), LogLevel::Warn);
        Ok(())
    }

    #[test]
    fn trace_unknown_components_and_unknown_members_are_refused() {
        for body in [
            r#"{"level":"trace"}"#,
            r#"{"level":"info","components":{"gateway":"debug"}}"#,
            r#"{"level":"info","components":{"webui":"debug"}}"#,
            r#"{"level":"info","tenantId":"t"}"#,
            r#"{"components":{"engine":"debug"}}"#,
        ] {
            assert!(
                serde_json::from_str::<ManagedLogging>(body).is_err(),
                "{body}"
            );
        }
    }

    #[test]
    fn debug_until_must_be_a_utc_timestamp() {
        assert!(
            serde_json::from_str::<ManagedLogging>(
                r#"{"level":"debug","debugUntil":"2030-01-01T00:00:00.000Z"}"#
            )
            .is_ok()
        );
        for value in [
            "2030-01-01",
            "2030-01-01T00:00:00+01:00",
            "tomorrow",
            "",
            "2030-01-01T00:00:00.000Z\n",
        ] {
            let body = serde_json::json!({ "level": "debug", "debugUntil": value });
            assert!(
                serde_json::from_value::<ManagedLogging>(body).is_err(),
                "{value}"
            );
        }
    }

    #[test]
    fn an_unset_member_is_never_written() -> Result<(), serde_json::Error> {
        let logging = ManagedLogging {
            level: LogLevel::Info,
            components: None,
            debug_until: None,
        };
        assert_eq!(serde_json::to_string(&logging)?, r#"{"level":"info"}"#);
        Ok(())
    }
}
