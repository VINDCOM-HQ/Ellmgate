use ellmgate_engine_api::settings::{EffectiveSettings, LoggingComponent, ManagedLogging};
use ellmgate_platform_log::{Applied, ManagedLevel};

#[must_use]
pub fn for_tui(logging: &ManagedLogging) -> Option<ellmgate_platform_log::ManagedLogging> {
    let level = ManagedLevel::parse(logging.level_for(LoggingComponent::Tui).as_str())?;
    Some(ellmgate_platform_log::ManagedLogging {
        level,
        debug_until: logging
            .debug_until
            .as_deref()
            .and_then(ellmgate_platform_log::parse_utc_timestamp),
    })
}

pub fn apply(settings: &EffectiveSettings) -> Applied {
    ellmgate_platform_log::apply_managed_level(settings.logging.as_ref().and_then(for_tui))
}

#[cfg(test)]
mod tests {
    use ellmgate_engine_api::settings::{LogLevel, LoggingComponents};

    use super::*;

    #[test]
    fn the_tui_takes_its_own_override_and_the_debug_end() {
        let logging = ManagedLogging {
            level: LogLevel::Warn,
            components: Some(LoggingComponents {
                tui: Some(LogLevel::Debug),
                ..LoggingComponents::default()
            }),
            debug_until: Some("2030-01-01T00:00:00.000Z".to_string()),
        };
        let managed = for_tui(&logging);
        assert_eq!(
            managed.map(|managed| managed.level),
            Some(ManagedLevel::Debug)
        );
        assert!(managed.is_some_and(|managed| managed.debug_until.is_some()));
    }

    #[test]
    fn without_an_override_the_tui_takes_the_default() {
        let logging = ManagedLogging {
            level: LogLevel::Error,
            components: Some(LoggingComponents {
                engine: Some(LogLevel::Debug),
                ..LoggingComponents::default()
            }),
            debug_until: None,
        };
        assert_eq!(
            for_tui(&logging).map(|managed| managed.level),
            Some(ManagedLevel::Error)
        );
    }
}
