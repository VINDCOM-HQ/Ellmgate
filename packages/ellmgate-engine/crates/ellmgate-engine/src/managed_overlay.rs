use serde_json::{Value, json};

use crate::config::merge_deep;
use crate::config_get::{
    CONFIG_FORMAT_UNSUPPORTED, log_refused_managed_config, provisioned_config,
    unprovisioned_config, unprovisioned_config_with, unprovisioned_reader,
};
use crate::enrollment::console::{AdminConsole, managed_dir, provisioned_dir};

pub(crate) struct Provisioned {
    pub(crate) config: Value,
    pub(crate) applied: bool,
    pub(crate) refused: Option<&'static str>,
    pub(crate) offline_expired: bool,
}

pub(crate) fn admin_overlay(provisioned: Value, admin: Result<Value, &'static str>) -> Value {
    match admin {
        Ok(admin) => merge_deep(provisioned, admin),
        Err(reason) => {
            log_refused_managed_config(reason);
            provisioned
        }
    }
}

fn is_applied(config: &Value) -> bool {
    config.as_object().is_some_and(|config| !config.is_empty())
}

pub(crate) fn provisioned_with_admin_inputs(console: &AdminConsole) -> Provisioned {
    let bound = crate::config_trust::bound_trust(console);
    let cache = provisioned_dir();
    let outcome = cache
        .as_deref()
        .map(|dir| provisioned_config(dir, &bound))
        .unwrap_or_else(|| Ok(json!({})));
    let refused = outcome.as_ref().err().copied();
    if refused == Some(CONFIG_FORMAT_UNSUPPORTED)
        && let Some(dir) = cache.as_deref()
    {
        crate::provision::retire_unsupported_cache(dir);
    }
    let provisioned = outcome.unwrap_or_else(|reason| {
        log_refused_managed_config(reason);
        json!({})
    });
    let offline_expired = is_applied(&provisioned)
        && cache.as_deref().is_some_and(|dir| {
            crate::provision::cached_config_is_stale_in(dir, crate::clock::now_ms())
        });
    let provisioned = crate::managed_secrets::merge(provisioned, &crate::managed_secrets::load());
    let applied = is_applied(&provisioned);
    let config = match developer_machine_dir().filter(|machine| Some(machine) != cache.as_ref()) {
        Some(machine) => admin_overlay(
            provisioned,
            unprovisioned_config_with(&machine, unprovisioned_reader(&machine)),
        ),
        None => provisioned,
    };
    Provisioned {
        config,
        applied,
        refused,
        offline_expired,
    }
}

fn developer_machine_dir() -> Option<std::path::PathBuf> {
    if cfg!(debug_assertions) {
        managed_dir()
    } else {
        None
    }
}

pub(crate) enum ManagedState {
    Unmanaged(Value),
    Managed(Provisioned),
    Invalid,
}

impl ManagedState {
    pub(crate) fn config(&self) -> &Value {
        static EMPTY: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
        match self {
            Self::Unmanaged(config) => config,
            Self::Managed(provisioned) => &provisioned.config,
            Self::Invalid => EMPTY.get_or_init(|| json!({})),
        }
    }
}

fn with_developer_providers(config: Value, providers: Option<String>) -> Value {
    match providers.as_deref().and_then(crate::config::parse_json) {
        Some(providers) => merge_deep(config, json!({ "provider": providers })),
        None => config,
    }
}

fn unmanaged_config() -> Value {
    let machine = developer_machine_dir()
        .map(|dir| unprovisioned_config(&dir))
        .unwrap_or_else(|| json!({}));
    with_developer_providers(
        machine,
        crate::config::development_env("ELLMGATE_DEV_PROVIDERS"),
    )
}

pub(crate) fn managed_state() -> ManagedState {
    match crate::enrollment::console::resolve_admin_console() {
        Ok(None) => ManagedState::Unmanaged(unmanaged_config()),
        Ok(Some(console)) => ManagedState::Managed(provisioned_with_admin_inputs(&console)),
        Err(_) => {
            log_refused_managed_config("invalid_console");
            ManagedState::Invalid
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_admin_inputs_win_over_the_provisioned_user_cache() {
        let provisioned = json!({"model":"provider/model","permission":{"bash":"allow"}});
        let admin = json!({"permission":{"bash":"deny"}});
        assert_eq!(
            admin_overlay(provisioned.clone(), Ok(admin)),
            json!({"model":"provider/model","permission":{"bash":"deny"}})
        );
        assert_eq!(
            admin_overlay(provisioned.clone(), Err("not_administrator_owned")),
            provisioned
        );
        assert_eq!(
            admin_overlay(json!({}), Ok(json!({"permission":{"edit":"deny"}}))),
            json!({"permission":{"edit":"deny"}})
        );
    }

    #[test]
    fn the_machine_directory_layer_exists_only_in_debug_builds() {
        assert_eq!(
            developer_machine_dir().is_some(),
            cfg!(debug_assertions) && managed_dir().is_some()
        );
    }

    #[test]
    fn developer_providers_join_the_unmanaged_config_as_the_provider_catalogue() {
        let providers = r#"{"fake":{"models":{"scripted":{"name":"Scripted"}}}}"#;
        assert_eq!(
            with_developer_providers(
                json!({"model":"fake/scripted"}),
                Some(providers.to_string())
            ),
            json!({"model":"fake/scripted","provider":{"fake":{"models":{"scripted":{"name":"Scripted"}}}}})
        );
    }

    #[test]
    fn missing_or_unreadable_developer_providers_change_nothing() {
        let config = json!({"model":"provider/model"});
        assert_eq!(with_developer_providers(config.clone(), None), config);
        assert_eq!(
            with_developer_providers(config.clone(), Some(String::from("not json"))),
            config
        );
        assert_eq!(
            with_developer_providers(config.clone(), Some(String::from("[1,2]"))),
            config
        );
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_has_no_developer_providers() {
        assert_eq!(unmanaged_config(), json!({}));
    }

    #[test]
    fn only_a_verified_provisioned_config_counts_as_applied() {
        assert!(!is_applied(&json!({})));
        assert!(!is_applied(&json!(null)));
        assert!(is_applied(&json!({"model":"provider/model"})));
    }
}
