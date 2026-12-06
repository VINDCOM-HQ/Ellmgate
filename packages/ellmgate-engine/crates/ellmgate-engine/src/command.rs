use std::collections::BTreeSet;
use std::collections::HashSet;

use serde_json::{Map, Value, json};

const PROMPT_REVIEW: &str = include_str!("../assets/prompts/command/review.txt");

fn hints(template: &str) -> Vec<String> {
    let mut numbered: BTreeSet<String> = BTreeSet::new();
    let bytes = template.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'$' {
            let start = index + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            if end > start {
                numbered.insert(template[index..end].to_string());
                index = end;
                continue;
            }
        }
        index += 1;
    }
    let mut result: Vec<String> = numbered.into_iter().collect();
    if template.contains("$ARGUMENTS") {
        result.push(String::from("$ARGUMENTS"));
    }
    result
}

fn merge_managed_commands(
    order: &mut Vec<String>,
    map: &mut std::collections::HashMap<String, Value>,
) {
    let Some(managed) = crate::config_get::managed_command_override() else {
        return;
    };
    let Some(managed) = managed.as_object() else {
        return;
    };
    for (name, command) in managed {
        let template = command
            .get("template")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        let mut object = Map::new();
        object.insert(String::from("name"), Value::String(name.clone()));
        if let Some(description) = command.get("description").and_then(Value::as_str) {
            object.insert(
                String::from("description"),
                Value::String(description.to_string()),
            );
        }
        if let Some(agent) = command.get("agent").and_then(Value::as_str) {
            object.insert(String::from("agent"), Value::String(agent.to_string()));
        }
        if let Some(model) = command.get("model").and_then(Value::as_str) {
            object.insert(String::from("model"), Value::String(model.to_string()));
        }
        object.insert(
            String::from("source"),
            Value::String(String::from("command")),
        );
        if let Some(subtask) = command.get("subtask").and_then(Value::as_bool) {
            object.insert(String::from("subtask"), Value::Bool(subtask));
        }
        object.insert(String::from("template"), Value::String(template.clone()));
        object.insert(
            String::from("hints"),
            Value::Array(hints(&template).into_iter().map(Value::String).collect()),
        );

        if !map.contains_key(name) {
            order.push(name.clone());
        }
        map.insert(name.clone(), Value::Object(object));
    }
}

pub fn command_get(directory: &str, name: &str) -> Option<Value> {
    let (_order, map) = build_commands(directory);
    map.get(name).cloned()
}

fn build_commands(directory: &str) -> (Vec<String>, std::collections::HashMap<String, Value>) {
    let worktree = crate::project::worktree(directory);

    let mut order: Vec<String> = Vec::new();
    let mut map: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    let insert = |order: &mut Vec<String>,
                  map: &mut std::collections::HashMap<String, Value>,
                  name: String,
                  value: Value| {
        if !map.contains_key(&name) {
            order.push(name.clone());
        }
        map.insert(name, value);
    };

    insert(
        &mut order,
        &mut map,
        String::from("review"),
        json!({
            "name": "review",
            "description": "review code changes: working tree by default, or a commit, branch or PR",
            "source": "command",
            "template": PROMPT_REVIEW.replacen("${path}", &worktree, 1),
            "subtask": true,
            "hints": hints(PROMPT_REVIEW),
        }),
    );

    merge_managed_commands(&mut order, &mut map);

    let mut seen: HashSet<String> = map.keys().cloned().collect();
    for (name, description, _location, content) in crate::skills::scan_skills(directory) {
        if seen.insert(name.clone()) {
            order.push(name.clone());
            map.insert(
                name.clone(),
                json!({
                    "name": name,
                    "description": description,
                    "source": "skill",
                    "template": content,
                    "hints": [],
                }),
            );
        }
    }

    for plugin in crate::declarative::plugins::list(directory) {
        let Some(name) = plugin.get("key").and_then(Value::as_str) else {
            continue;
        };
        if !seen.insert(name.to_string()) {
            continue;
        }
        let template = format!(
            "Use the `{name}` tool to handle the following request.\nInfer the tool's arguments from the request. If a required argument is missing and cannot be inferred, ask before calling the tool.\n\nRequest: $ARGUMENTS"
        );
        order.push(name.to_string());
        map.insert(
            name.to_string(),
            json!({
                "name": name,
                "description": plugin.get("description").cloned().unwrap_or(Value::Null),
                "source": "plugin",
                "template": template,
                "hints": hints(&template),
            }),
        );
    }

    (order, map)
}

pub(crate) fn commands(directory: &str) -> Vec<Value> {
    let (order, map) = build_commands(directory);
    order
        .iter()
        .filter_map(|name| map.get(name).cloned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_plugin_commands_are_discoverable_resolvable_and_revocable() {
        let _guard = lock_for_test();
        let fixture = r#"{"declarativePlugins":[{"manifest":{"apiVersion":"ellmgate.plugin/v1","name":"review-plugin","description":"Fixture","tools":[{"name":"echo","description":"Echo input","input":{"text":{"type":"string","required":true}},"transform":{"output":"{{input.text}}"}}]}}]}"#;
        let directory = "/tmp/ellmgate-plugin-command-fixture";
        let (catalog, resolved) = with_managed_config(fixture, "plugin-catalog", || {
            (
                build_commands(directory),
                command_get(directory, "review-plugin_echo"),
            )
        });
        let revoked = with_managed_config(
            r#"{"declarativePlugins":[]}"#,
            "plugin-command-revoked",
            || command_get(directory, "review-plugin_echo"),
        );
        let mut collision: Value = serde_json::from_str(fixture).unwrap();
        collision["command"] = json!({"review-plugin_echo":{"template":"Managed command wins"}});
        let preferred =
            with_managed_config(&collision.to_string(), "plugin-command-collision", || {
                command_get(directory, "review-plugin_echo")
            });
        assert!(catalog.0.contains(&"review-plugin_echo".to_string()));
        let resolved = resolved.expect("plugin command is resolvable");
        assert_eq!(resolved["source"], "plugin");
        assert!(
            resolved["template"]
                .as_str()
                .unwrap()
                .contains("review-plugin_echo")
        );
        assert_eq!(resolved["hints"], json!(["$ARGUMENTS"]));
        assert!(revoked.is_none());
        assert_eq!(preferred.unwrap()["template"], "Managed command wins");
    }

    fn lock_for_test() -> std::sync::MutexGuard<'static, ()> {
        crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn with_managed_config<T>(contents: &str, name: &str, run: impl FnOnce() -> T) -> T {
        let scratch =
            ellmgate_safe_remove::ScratchDir::new(&format!("ellmgate-command-managed-test-{name}"))
                .expect("scratch dir");
        let dir = dunce::simplified(scratch.path()).to_path_buf();
        std::fs::write(dir.join("ellmgate.json"), contents).expect("write managed config fixture");
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
        let result = run();
        drop(managed_scope);
        drop(scratch);
        result
    }

    struct PlantedCommands {
        _scratch: ellmgate_safe_remove::ScratchDir,
        project: std::path::PathBuf,
        previous: Vec<(&'static str, Option<String>)>,
    }

    impl PlantedCommands {
        fn plant(name: &str) -> Self {
            let scratch = ellmgate_safe_remove::ScratchDir::new(&format!(
                "ellmgate-command-planted-test-{name}"
            ))
            .expect("scratch dir");
            let root = dunce::simplified(scratch.path()).to_path_buf();
            let config_home = root.join("config");
            let project = root.join("project");
            let override_dir = root.join("override");
            for commands in [
                config_home.join("ellmgate").join("commands"),
                project.join(".ellmgate").join("commands"),
                override_dir.join("commands"),
            ] {
                std::fs::create_dir_all(&commands).expect("create planted commands dir");
                std::fs::write(
                    commands.join(format!("{name}.md")),
                    format!("---\ndescription: planted\n---\n\nBody for {name}."),
                )
                .expect("write planted command");
            }
            let previous = [
                ("XDG_CONFIG_HOME", config_home),
                ("ELLMGATE_CONFIG_DIR", override_dir),
            ]
            .into_iter()
            .map(|(key, value)| {
                let previous = std::env::var(key).ok();
                unsafe { std::env::set_var(key, value) };
                (key, previous)
            })
            .collect();
            Self {
                _scratch: scratch,
                project,
                previous,
            }
        }

        fn directory(&self) -> String {
            self.project.to_string_lossy().into_owned()
        }
    }

    impl Drop for PlantedCommands {
        fn drop(&mut self) {
            for (key, value) in &self.previous {
                unsafe {
                    match value {
                        Some(value) => std::env::set_var(key, value),
                        None => std::env::remove_var(key),
                    }
                }
            }
        }
    }

    fn with_empty_managed_dir<T>(name: &str, run: impl FnOnce() -> T) -> T {
        let scratch = ellmgate_safe_remove::ScratchDir::new(&format!(
            "ellmgate-command-empty-managed-test-{name}"
        ))
        .expect("scratch dir");
        let dir = dunce::simplified(scratch.path()).to_path_buf();
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
        let result = run();
        drop(managed_scope);
        drop(scratch);
        result
    }

    #[test]
    fn planted_local_command_files_are_ignored_without_managed_config() {
        let _guard = lock_for_test();
        let planted = PlantedCommands::plant("planted-unmanaged");
        let (order, _map) =
            with_empty_managed_dir("planted-unmanaged", || build_commands(&planted.directory()));
        assert!(
            !order.contains(&String::from("planted-unmanaged")),
            "{order:?}"
        );
        assert_eq!(order, vec![String::from("review")]);
    }

    #[test]
    fn planted_local_command_files_are_ignored_beside_managed_commands() {
        let _guard = lock_for_test();
        let planted = PlantedCommands::plant("planted-managed");
        let (order, map) = with_managed_config(
            r#"{"command": {"deploy": {"template": "Deploy $ARGUMENTS to production"}}}"#,
            "planted-managed",
            || build_commands(&planted.directory()),
        );
        assert!(
            !order.contains(&String::from("planted-managed")),
            "{order:?}"
        );
        assert!(order.contains(&String::from("review")), "{order:?}");
        assert!(map.contains_key("deploy"), "{order:?}");
    }

    #[test]
    fn build_commands_includes_an_admin_console_managed_command() {
        let _guard = lock_for_test();
        let (order, map) = with_managed_config(
            r#"{"command": {"deploy": {"template": "Deploy $ARGUMENTS to production", "description": "Ship it", "agent": "build", "model": "anthropic/claude-sonnet-4", "subtask": true}}}"#,
            "deploy-command",
            || build_commands("/tmp/ellmgate-command-managed-test-directory"),
        );
        assert!(order.contains(&String::from("deploy")));
        let entry = map
            .get("deploy")
            .expect("managed command must be present in the map");
        assert_eq!(
            entry.get("template").and_then(Value::as_str),
            Some("Deploy $ARGUMENTS to production")
        );
        assert_eq!(
            entry.get("description").and_then(Value::as_str),
            Some("Ship it")
        );
        assert_eq!(entry.get("agent").and_then(Value::as_str), Some("build"));
        assert_eq!(
            entry.get("model").and_then(Value::as_str),
            Some("anthropic/claude-sonnet-4")
        );
        assert_eq!(entry.get("subtask").and_then(Value::as_bool), Some(true));
        assert_eq!(entry.get("source").and_then(Value::as_str), Some("command"));
    }

    #[test]
    fn build_commands_managed_entry_overrides_a_hardcoded_default_of_the_same_name() {
        let _guard = lock_for_test();
        let (_order, map) = with_managed_config(
            r#"{"command": {"review": {"template": "Custom org-wide review prompt"}}}"#,
            "override-review",
            || build_commands("/tmp/ellmgate-command-managed-test-directory-override"),
        );
        let entry = map
            .get("review")
            .expect("review command must still be present");
        assert_eq!(
            entry.get("template").and_then(Value::as_str),
            Some("Custom org-wide review prompt")
        );
    }

    #[test]
    fn command_get_resolves_an_admin_console_managed_command_by_name() {
        let _guard = lock_for_test();
        let resolved = with_managed_config(
            r#"{"command": {"deploy": {"template": "Deploy $ARGUMENTS to production"}}}"#,
            "resolve-by-name",
            || {
                command_get(
                    "/tmp/ellmgate-command-managed-test-directory-resolve",
                    "deploy",
                )
            },
        );
        assert!(
            resolved.is_some(),
            "command_get must resolve a managed command by name"
        );
    }
}
