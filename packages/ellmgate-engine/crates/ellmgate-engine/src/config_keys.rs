use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use serde_json::{Map, Value};

pub const USER_CONFIG_KEYS: &[&str] = &[
    "advisor",
    "agent",
    "command",
    "compaction",
    "declarativePlugins",
    "enterprise",
    "experimental",
    "formatter",
    "gateway",
    "languagePolicy",
    "mcp",
    "memory",
    "memoryPolicy",
    "model",
    "permission",
    "plugin",
    "provider",
    "server",
    "skills",
    "snapshot",
    "tools",
    "webSearch",
];

pub const MANAGED_ONLY_CONFIG_KEYS: &[&str] = &[
    "agentAvailability",
    "auditRecording",
    "dlp",
    "documents",
    "elevatedExecution",
    "extensions",
    "improvementPolicy",
    "logging",
    "networkProxy",
    "permission_intents",
    "permission_rules",
    "policyBlock",
    "policyControls",
    "security",
    "sessionExports",
    "subagentPolicy",
    "trustedCaCertificates",
];

pub const RETIRED_CONFIG_KEYS: &[&str] = &[
    "$schema",
    "agent.*.permission.__originalKeys",
    "autoshare",
    "autoupdate",
    "devops",
    "experimental.advisor",
    "experimental.advisorModel",
    "experimental.batch_tool",
    "experimental.continue_loop_on_deny",
    "experimental.disable_paste_summary",
    "experimental.dream",
    "experimental.harness.auto_activation_threshold",
    "experimental.harness.enabled",
    "experimental.harness.evaluator_run_tests",
    "experimental.harness.evaluator_test_command",
    "experimental.harness.max_evaluator_retries",
    "experimental.harness.max_sprints",
    "experimental.mcp_timeout",
    "experimental.openTelemetry",
    "experimental.primary_tools",
    "experimental.tool_search_threshold",
    "hooks",
    "keybinds",
    "layout",
    "mode",
    "permission.__originalKeys",
    "provider.*.options.setCacheKey",
    "server.cors",
    "server.mdns",
    "server.mdnsDomain",
    "share",
    "small_model",
    "tui",
    "username",
];

const ANY_ENTRY: &str = "*";
const PATH_SEPARATOR: char = '.';

fn warned() -> &'static Mutex<HashSet<&'static str>> {
    static WARNED: OnceLock<Mutex<HashSet<&'static str>>> = OnceLock::new();
    WARNED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn first_sighting(key: &'static str) -> bool {
    warned()
        .lock()
        .map(|mut seen| seen.insert(key))
        .unwrap_or(true)
}

fn report_managed_only(key: &'static str) {
    if first_sighting(key) {
        tracing::warn!(
            event = "config.managed_only_key_ignored",
            key,
            "ignoring a managed-only key in user config; it is only accepted from verified provisioning"
        );
    }
}

fn report_retired(key: &'static str) {
    if first_sighting(key) {
        tracing::warn!(
            event = "config.retired_key_ignored",
            key,
            "ignoring a retired config key; it no longer has any effect and can be deleted"
        );
    }
}

fn strip_keys(
    config: &mut Map<String, Value>,
    keys: &'static [&'static str],
    report: fn(&'static str),
) -> Vec<&'static str> {
    let removed: Vec<&'static str> = keys
        .iter()
        .copied()
        .filter(|key| config.remove(*key).is_some())
        .collect();
    removed.iter().copied().for_each(report);
    removed
}

pub fn ignore_managed_only_keys(config: &mut Map<String, Value>) -> Vec<&'static str> {
    strip_keys(config, MANAGED_ONLY_CONFIG_KEYS, report_managed_only)
}

fn remove_at(config: &mut Map<String, Value>, segments: &[&str]) -> bool {
    match segments {
        [] => false,
        [leaf] => config.remove(*leaf).is_some(),
        [branch, rest @ ..] if *branch == ANY_ENTRY => config
            .values_mut()
            .filter_map(Value::as_object_mut)
            .fold(false, |removed, entry| remove_at(entry, rest) || removed),
        [branch, rest @ ..] => config
            .get_mut(*branch)
            .and_then(Value::as_object_mut)
            .is_some_and(|entry| remove_at(entry, rest)),
    }
}

fn remove_retired_path(config: &mut Map<String, Value>, path: &str) -> bool {
    let segments: Vec<&str> = path.split(PATH_SEPARATOR).collect();
    remove_at(config, &segments)
}

pub fn ignore_retired_keys(config: &mut Map<String, Value>) -> Vec<&'static str> {
    let removed: Vec<&'static str> = RETIRED_CONFIG_KEYS
        .iter()
        .copied()
        .filter(|path| remove_retired_path(config, path))
        .collect();
    removed.iter().copied().for_each(report_retired);
    removed
}

pub fn without_managed_only_keys(config: Value) -> Value {
    match config {
        Value::Object(mut map) => {
            ignore_managed_only_keys(&mut map);
            Value::Object(map)
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::*;

    fn user_config(key: &str) -> Map<String, Value> {
        let mut config = Map::new();
        config.insert(String::from("model"), json!("anthropic/claude"));
        config.insert(String::from(key), json!({ "widened": true }));
        config
    }

    fn assert_ignored(key: &str) {
        let mut config = user_config(key);
        let ignored = ignore_managed_only_keys(&mut config);
        assert_eq!(ignored, vec![key]);
        assert!(!config.contains_key(key));
        assert_eq!(config.get("model"), Some(&json!("anthropic/claude")));
    }

    #[test]
    fn user_config_agent_availability_is_ignored() {
        assert_ignored("agentAvailability");
    }

    #[test]
    fn a_user_config_sub_agent_policy_is_ignored() {
        assert_ignored("subagentPolicy");
    }

    #[test]
    fn a_user_config_improvement_policy_is_ignored() {
        assert_ignored("improvementPolicy");
    }

    #[test]
    fn a_user_config_dlp_section_is_ignored() {
        assert_ignored("dlp");
    }

    #[test]
    fn user_config_permission_intents_are_ignored() {
        assert_ignored("permission_intents");
    }

    #[test]
    fn user_config_permission_rules_are_ignored() {
        assert_ignored("permission_rules");
    }

    #[test]
    fn a_user_config_security_section_is_ignored() {
        assert_ignored("security");
    }

    #[test]
    fn a_user_config_session_exports_section_is_ignored() {
        assert_ignored("sessionExports");
    }

    #[test]
    fn user_config_trusted_authorities_are_ignored() {
        assert_ignored("trustedCaCertificates");
    }

    #[test]
    fn a_user_config_network_proxy_is_ignored() {
        assert_ignored("networkProxy");
    }

    #[test]
    fn user_config_keys_are_never_stripped() {
        let mut config = Map::new();
        for key in USER_CONFIG_KEYS {
            config.insert((*key).to_string(), json!({}));
        }
        assert!(ignore_managed_only_keys(&mut config).is_empty());
        assert_eq!(config.len(), USER_CONFIG_KEYS.len());
    }

    fn place_at(config: &mut Map<String, Value>, segments: &[&str]) {
        match segments {
            [] => {}
            [leaf] => {
                config.insert((*leaf).to_string(), json!(true));
            }
            [branch, rest @ ..] => {
                let key = if *branch == ANY_ENTRY {
                    "example"
                } else {
                    branch
                };
                let entry = config.entry(key.to_string()).or_insert_with(|| json!({}));
                if let Some(child) = entry.as_object_mut() {
                    place_at(child, rest);
                }
            }
        }
    }

    fn config_with_every_retired_path() -> Map<String, Value> {
        let mut config = Map::new();
        for key in USER_CONFIG_KEYS {
            config.insert((*key).to_string(), json!({ "kept": true }));
        }
        for path in RETIRED_CONFIG_KEYS {
            let segments: Vec<&str> = path.split(PATH_SEPARATOR).collect();
            place_at(&mut config, &segments);
        }
        config
    }

    #[test]
    fn retired_keys_are_dropped_and_everything_else_is_kept() {
        let mut config = config_with_every_retired_path();
        let removed = ignore_retired_keys(&mut config);
        assert_eq!(removed, RETIRED_CONFIG_KEYS.to_vec());
        for key in USER_CONFIG_KEYS {
            assert_eq!(config[*key]["kept"], json!(true), "{key} lost its value");
        }
        for path in RETIRED_CONFIG_KEYS {
            assert!(!remove_retired_path(&mut config, path), "{path} survived");
        }
        assert!(ignore_retired_keys(&mut config).is_empty());
    }

    #[test]
    fn a_wildcard_path_removes_the_key_from_every_entry() {
        let mut config = Map::new();
        config.insert(
            String::from("provider"),
            json!({
                "a": { "options": { "setCacheKey": true, "baseURL": "https://a" } },
                "b": { "options": { "setCacheKey": false } },
                "c": "not an object"
            }),
        );
        assert!(remove_retired_path(
            &mut config,
            "provider.*.options.setCacheKey"
        ));
        assert_eq!(
            Value::Object(config),
            json!({
                "provider": {
                    "a": { "options": { "baseURL": "https://a" } },
                    "b": { "options": {} },
                    "c": "not an object"
                }
            })
        );
    }

    #[test]
    fn a_nested_path_leaves_a_non_object_parent_alone() {
        let mut config = Map::new();
        config.insert(String::from("server"), json!("127.0.0.1"));
        assert!(!remove_retired_path(&mut config, "server.mdns"));
        assert_eq!(config["server"], json!("127.0.0.1"));
    }

    #[test]
    fn no_key_is_both_retired_and_current() {
        let overlap: Vec<&str> = RETIRED_CONFIG_KEYS
            .iter()
            .copied()
            .filter(|key| USER_CONFIG_KEYS.contains(key) || MANAGED_ONLY_CONFIG_KEYS.contains(key))
            .collect();
        assert!(overlap.is_empty(), "{overlap:?}");
    }

    #[test]
    fn retired_paths_are_sorted_and_unique() {
        let mut sorted = RETIRED_CONFIG_KEYS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted, RETIRED_CONFIG_KEYS.to_vec());
    }

    #[test]
    fn a_non_object_config_is_returned_unchanged() {
        assert_eq!(without_managed_only_keys(json!(null)), json!(null));
        assert_eq!(
            without_managed_only_keys(json!({ "security": {}, "model": "x" })),
            json!({ "model": "x" })
        );
    }
}
