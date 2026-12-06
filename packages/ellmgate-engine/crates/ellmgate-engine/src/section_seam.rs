use std::sync::OnceLock;

use ellmgate_engine_config::Extensions;
use serde_json::{Map, Value};

use crate::config_keys::{MANAGED_ONLY_CONFIG_KEYS, USER_CONFIG_KEYS};

pub const EXTENSIONS_KEY: &str = "extensions";

#[derive(Debug, Clone, PartialEq)]
pub struct ExtensionSection {
    pub key: &'static str,
    pub value: Value,
}

pub trait ExtensionSectionHooks: Send + Sync {
    fn runtime_sections(&self, extensions: &Extensions) -> Vec<ExtensionSection>;
}

pub struct CommunityExtensionSections;

impl ExtensionSectionHooks for CommunityExtensionSections {
    fn runtime_sections(&self, _extensions: &Extensions) -> Vec<ExtensionSection> {
        Vec::new()
    }
}

static COMMUNITY: CommunityExtensionSections = CommunityExtensionSections;
static HOOKS: OnceLock<&'static dyn ExtensionSectionHooks> = OnceLock::new();

pub(crate) fn install(hooks: &'static dyn ExtensionSectionHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

#[must_use]
pub fn hooks() -> &'static dyn ExtensionSectionHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

pub(crate) fn managed_extensions(managed: &Value) -> Extensions {
    let Some(raw) = managed.get(EXTENSIONS_KEY) else {
        return Extensions::default();
    };
    serde_json::from_value(raw.clone()).unwrap_or_else(|_| {
        tracing::warn!(
            event = "managed_extensions",
            outcome = "refused",
            "the managed extension sections do not match their schema and were not applied"
        );
        Extensions::default()
    })
}

fn reserved(key: &str, managed: &Value) -> bool {
    USER_CONFIG_KEYS.contains(&key)
        || MANAGED_ONLY_CONFIG_KEYS.contains(&key)
        || managed.get(key).is_some()
}

pub(crate) fn apply_with(
    result: &mut Map<String, Value>,
    managed: &Value,
    hooks: &dyn ExtensionSectionHooks,
) {
    let extensions = managed_extensions(managed);
    for section in hooks.runtime_sections(&extensions) {
        if reserved(section.key, managed) {
            tracing::warn!(
                event = "managed_extensions",
                outcome = "refused",
                key = section.key,
                "an extension section may not replace a Community configuration key"
            );
            continue;
        }
        result.insert(section.key.to_string(), section.value);
    }
}

pub(crate) fn apply(result: &mut Map<String, Value>, managed: &Value) {
    apply_with(result, managed, hooks());
}

#[cfg(test)]
#[path = "section_seam_tests.rs"]
mod tests;
