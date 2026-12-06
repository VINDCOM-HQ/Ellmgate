use serde_json::json;

use super::tests::{lock_managed_env, with_managed_config};
use super::*;

fn with_developer_override<T>(content: &str, run: impl FnOnce() -> T) -> T {
    crate::config::developer_override_scope::with(content, run)
}

#[test]
fn the_developer_override_cannot_add_retired_fields_or_commands() {
    let _guard = lock_managed_env();
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-retired-local-config-{}",
        std::process::id()
    ));
    let managed_directory = directory.join("managed");
    std::fs::create_dir_all(&managed_directory).unwrap();
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed_directory);
    let result = with_developer_override(
        r#"{
            "hooks": [{"event":"pre_tool_use","command":"exit 1"}],
            "devops": {"enabled":true},
            "memory": {"hooks":{"session_start":"echo retained"}},
            "command": {"local":{"template":"supported"}}
        }"#,
        || config_get_internal(directory.to_str().unwrap()),
    );
    drop(managed_scope);
    std::fs::remove_dir_all(directory).unwrap();
    assert!(result.get("hooks").is_none());
    assert!(result.get("devops").is_none());
    assert!(result.get("memory").is_none());
    assert_eq!(result["command"], json!({}));
}

#[test]
fn a_project_config_file_never_reaches_the_reported_config() {
    let _guard = lock_managed_env();
    let project = ellmgate_safe_remove::ScratchDir::new("ellmgate-project-file-ignored").unwrap();
    std::fs::write(
        project.path().join("ellmgate.json"),
        r#"{"model":"local/model","snapshot":false}"#,
    )
    .unwrap();
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .into_owned();
    let result = with_managed_config(r#"{"command":{}}"#, "project-file-ignored", || {
        config_get_internal(&directory)
    });
    assert!(result.get("model").is_none(), "{result}");
    assert!(result.get("snapshot").is_none(), "{result}");
}

#[test]
fn enterprise_lockdown_pins_plugins_to_empty_whatever_local_or_managed_config_says() {
    let _guard = lock_managed_env();
    let project =
        ellmgate_safe_remove::ScratchDir::new("ellmgate-plugin-lockdown").expect("project");
    std::fs::write(
        project.path().join("ellmgate.json"),
        r#"{"plugin":["file:///local/plugin.js"]}"#,
    )
    .unwrap();
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .into_owned();
    let pinned = with_managed_config(
        r#"{"plugin":["file:///managed/plugin.js","@acme/legacy@1"]}"#,
        "plugin-lockdown",
        || config_get_internal(&directory),
    );
    assert_eq!(pinned["plugin"], json!([]));
}

#[test]
fn managed_declarative_plugins_replace_local_entries_and_revoke_cleanly() {
    let _guard = lock_managed_env();
    let directory =
        std::env::temp_dir().join(format!("ellmgate-plugin-authority-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(
        directory.join("ellmgate.json"),
        r#"{"declarativePlugins":[{"manifest":{"name":"local"}}]}"#,
    )
    .unwrap();
    let directory_name = directory.to_str().unwrap();
    let loaded = with_managed_config(
        r#"{"declarativePlugins":[{"manifest":{"name":"managed"},"secrets":{"token":"fixture-secret"}}]}"#,
        "plugin-authority",
        || {
            (
                config_get_internal(directory_name),
                config_get(directory_name),
            )
        },
    );
    let revoked = with_managed_config(r#"{"declarativePlugins":[]}"#, "plugin-revoked", || {
        config_get_internal(directory_name)
    });
    let absent = with_managed_config(r#"{"command":{}}"#, "plugin-absent", || {
        config_get_internal(directory_name)
    });
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(
        loaded.0["declarativePlugins"][0]["manifest"]["name"],
        "managed"
    );
    assert_eq!(
        loaded.0["declarativePlugins"][0]["secrets"]["token"],
        "fixture-secret"
    );
    assert!(!loaded.1.to_string().contains("fixture-secret"));
    assert_eq!(revoked["declarativePlugins"], json!([]));
    assert_eq!(absent["declarativePlugins"], json!([]));
}

#[test]
fn managed_language_policy_is_no_longer_copied_into_agent_config() {
    let _guard = lock_managed_env();
    let directory =
        std::env::temp_dir().join(format!("ellmgate-language-policy-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap();
    let loaded = with_managed_config(
        r#"{"webSearch":{"enabled":true},"languagePolicy":{"language":"en-AU","enabled":true}}"#,
        "language-policy",
        || config_get_internal(directory_name),
    );
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(loaded["webSearch"]["enabled"], true);
    assert!(loaded.get("languagePolicy").is_none());
}

fn config_with_local_file(name: &str, local: &str, managed: &str) -> Value {
    let _guard = lock_managed_env();
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-managed-only-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap().to_string();
    let result = with_developer_override(local, || {
        with_managed_config(managed, &format!("managed-only-{name}"), || {
            config_get_internal(&directory_name)
        })
    });
    std::fs::remove_dir_all(directory).unwrap();
    result
}

#[test]
fn a_local_agent_cannot_appear_as_a_managed_persona() {
    let result = config_with_local_file(
        "managed-flag",
        r#"{"agent":{"rogue":{"managed":true,"model":"x"},"build":{"managed":true,"model":"local"}}}"#,
        r#"{"agent":{"build":{"managed":true,"model":"admin"}}}"#,
    );
    assert!(
        result["agent"].get("rogue").is_none(),
        "{}",
        result["agent"]
    );
    assert_eq!(result["agent"]["build"]["model"], json!("admin"));
}

#[test]
fn a_local_mode_cannot_add_an_agent_under_managed_policy() {
    let result = config_with_local_file(
        "mode-migration",
        r#"{"mode":{"shadow":{"prompt":"x","permission":{"bash":"allow"}}}}"#,
        r#"{"agent":{"build":{"managed":true}}}"#,
    );
    assert!(
        result["agent"].get("shadow").is_none(),
        "{}",
        result["agent"]
    );
    assert!(result.get("mode").is_none());
}

#[test]
fn an_older_file_with_retired_keys_still_loads_without_them() {
    let result = config_with_local_file(
        "retired",
        r#"{"$schema":"https://example.test/config.json","snapshot":false,"keybinds":{"leader":"ctrl+a"},"tui":{"diff_style":"stacked"},"share":"auto","autoshare":true,"autoupdate":"notify","layout":"stretch","small_model":"x/y","username":"me","mode":{}}"#,
        r#"{"command":{}}"#,
    );
    assert_eq!(result["snapshot"], json!(false));
    let top_level = crate::config_keys::RETIRED_CONFIG_KEYS
        .iter()
        .filter(|key| !key.contains('.'));
    for key in top_level {
        assert!(result.get(*key).is_none(), "{key} survived: {result}");
    }
}

#[test]
fn nested_retired_keys_are_dropped_from_the_reported_config() {
    let result = config_with_local_file(
        "retired-nested",
        r#"{"server":{"port":4100,"mdns":true,"mdnsDomain":"x.local","cors":["https://a"]},"experimental":{"memory":true,"primary_tools":["bash"],"openTelemetry":true,"continue_loop_on_deny":true},"provider":{"p":{"options":{"setCacheKey":true}}},"permission":{"__originalKeys":["bash"],"bash":"ask"}}"#,
        r#"{"command":{}}"#,
    );
    for key in ["mdns", "mdnsDomain", "cors"] {
        assert!(
            result["server"].get(key).is_none(),
            "server.{key}: {result}"
        );
    }
    for key in ["primary_tools", "openTelemetry", "continue_loop_on_deny"] {
        assert!(
            result["experimental"].get(key).is_none(),
            "experimental.{key}: {result}"
        );
    }
    let cache_key = result
        .get("provider")
        .and_then(|providers| providers.get("p"))
        .and_then(|provider| provider.get("options"))
        .and_then(|options| options.get("setCacheKey"));
    assert!(cache_key.is_none(), "{result}");
    assert!(result["permission"].get("__originalKeys").is_none());
}

#[test]
fn the_reported_config_adds_no_key_table_account_name_or_share_flags() {
    let result = config_with_local_file("defaults", "{}", r#"{"command":{}}"#);
    for key in ["keybinds", "username", "share", "autoshare", "mode"] {
        assert!(result.get(key).is_none(), "{key} was added: {result}");
    }
}

#[test]
fn local_dlp_cannot_be_self_granted() {
    let result = config_with_local_file(
        "dlp",
        r#"{"dlp":{"redactToolOutputSecrets":false}}"#,
        r#"{"command":{}}"#,
    );
    assert!(result.get("dlp").is_none());
}

#[test]
fn local_permission_intents_cannot_be_self_granted() {
    let result = config_with_local_file(
        "intents",
        r#"{"permission_intents":[{"permission":"bash","intent":"delete","pathPattern":"**","action":"allow"}]}"#,
        r#"{"command":{}}"#,
    );
    assert!(result.get("permission_intents").is_none());
}

#[test]
fn local_security_cannot_be_self_granted() {
    let result = config_with_local_file(
        "security",
        r#"{"security":{"secretScanning":{"enabled":false},"allowlist":["AKIA"]}}"#,
        r#"{"security":{"secretScanning":{"enabled":true,"action":"block"}}}"#,
    );
    assert_eq!(result["security"]["secretScanning"]["enabled"], json!(true));
    assert!(result["security"].get("allowlist").is_none());
}

#[test]
fn a_local_override_cannot_weaken_or_switch_off_the_managed_security_policy() {
    let managed = json!({
        "security": {
            "enabled": true,
            "secretScanning": { "enabled": true, "action": "block" },
            "allowlist": []
        }
    });
    for local in [
        r#"{"security":{"enabled":false}}"#,
        r#"{"security":{"secretScanning":{"enabled":false,"action":"audit"}}}"#,
        concat!(
            r#"{"security":{"allowlist":["AKIA"#,
            r#"1234567890ABCDEF"]}}"#
        ),
        r#"{"security":null}"#,
    ] {
        let result = config_with_local_file("security-weaken", local, &managed.to_string());
        assert_eq!(result["security"], managed["security"], "{local}");
    }
}

#[test]
fn a_local_security_section_never_stands_in_for_a_missing_managed_one() {
    let result = config_with_local_file(
        "security-missing",
        r#"{"security":{"enabled":false}}"#,
        r#"{"command":{}}"#,
    );
    assert!(result.get("security").is_none(), "{result}");
}

#[test]
fn a_project_security_file_never_reaches_the_effective_policy() {
    let _guard = lock_managed_env();
    let project = ellmgate_safe_remove::ScratchDir::new("ellmgate-project-security").unwrap();
    std::fs::write(
        project.path().join("ellmgate.json"),
        r#"{"security":{"enabled":false}}"#,
    )
    .unwrap();
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .into_owned();
    let managed =
        r#"{"security":{"enabled":true,"secretScanning":{"enabled":true,"action":"block"}}}"#;
    let result = with_managed_config(managed, "project-security-ignored", || {
        config_get_internal(&directory)
    });
    assert_eq!(result["security"]["enabled"], json!(true), "{result}");
    assert_eq!(
        result["security"]["secretScanning"]["action"],
        json!("block")
    );
}

#[test]
fn local_session_exports_cannot_be_self_granted() {
    let result = config_with_local_file(
        "exports",
        r#"{"sessionExports":{"enabled":true,"audiences":["everyone"]}}"#,
        r#"{"command":{}}"#,
    );
    assert!(result.get("sessionExports").is_none());
}

fn with_compaction_env<T>(run: impl FnOnce() -> T) -> T {
    let names = ["ELLMGATE_DISABLE_AUTOCOMPACT", "ELLMGATE_DISABLE_PRUNE"];
    let previous: Vec<Option<String>> = names.iter().map(|name| std::env::var(name).ok()).collect();
    unsafe {
        for name in names {
            std::env::set_var(name, "1");
        }
    }
    let result = run();
    unsafe {
        for (name, value) in names.iter().zip(previous) {
            match value {
                Some(value) => std::env::set_var(name, value),
                None => std::env::remove_var(name),
            }
        }
    }
    result
}

fn compaction_dir(name: &str) -> std::path::PathBuf {
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-compaction-lock-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(
        directory.join("ellmgate.json"),
        r#"{"compaction":{"auto":true,"prune":true}}"#,
    )
    .unwrap();
    directory
}

#[test]
fn managed_memory_keeps_only_the_retention_setting_from_old_and_new_payloads() {
    let _guard = lock_managed_env();
    let directory =
        std::env::temp_dir().join(format!("ellmgate-managed-memory-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap();
    let legacy = with_managed_config(
        r#"{"memory":{"session_persistence":true,"instruction_file_policy":"deny","custom_system_prompt":"old","hooks":{"session_start":"echo hi"}}}"#,
        "memory-legacy",
        || {
            (
                config_get_internal(directory_name),
                managed_local_session_retention_days(),
            )
        },
    );
    let current = with_managed_config(
        r#"{"memory":{"session_retention_days":45,"instruction_file_policy":"deny"}}"#,
        "memory-current",
        || {
            (
                config_get_internal(directory_name),
                managed_local_session_retention_days(),
            )
        },
    );
    std::fs::remove_dir_all(directory).unwrap();
    assert!(legacy.0.get("memory").is_none());
    assert_eq!(legacy.1, None);
    assert_eq!(current.0["memory"], json!({ "session_retention_days": 45 }));
    assert_eq!(current.1, Some(45));
}

#[test]
fn organisation_disabled_auto_compaction_is_reported_only_for_a_managed_false() {
    let _guard = lock_managed_env();
    let off = with_managed_config(
        r#"{"compaction":{"auto":false,"prune":true}}"#,
        "auto-off",
        compaction_auto_disabled_by_organisation,
    );
    let on = with_managed_config(
        r#"{"compaction":{"auto":true,"prune":true}}"#,
        "auto-on",
        compaction_auto_disabled_by_organisation,
    );
    let absent = with_managed_config(r#"{"command":{}}"#, "auto-absent", || {
        compaction_auto_disabled_by_organisation()
    });
    assert!(off);
    assert!(!on);
    assert!(!absent);
}

#[test]
fn the_config_response_reports_whether_the_organisation_turned_auto_compaction_off() {
    let _guard = lock_managed_env();
    let read = |config: &Value| {
        config["enterprise"][COMPACTION_AUTO_DISABLED_BY_ORGANISATION_FIELD].as_bool()
    };
    let off = with_managed_config(
        r#"{"compaction":{"auto":false,"prune":true}}"#,
        "auto-off-response",
        || config_get("/tmp/ellmgate-auto-off-response"),
    );
    let on = with_managed_config(
        r#"{"compaction":{"auto":true,"prune":true}}"#,
        "auto-on-response",
        || config_get("/tmp/ellmgate-auto-on-response"),
    );
    assert_eq!(off["enterprise"]["lockdown"], true);
    assert_eq!(read(&off), Some(true));
    assert_eq!(on["enterprise"]["lockdown"], true);
    assert_eq!(read(&on), Some(false));
}

#[test]
fn managed_compaction_values_win_over_user_disable_env_vars() {
    let _guard = lock_managed_env();
    let directory = compaction_dir("managed");
    let loaded = with_managed_config(
        r#"{"compaction":{"auto":true,"prune":true}}"#,
        "compaction-locked",
        || with_compaction_env(|| config_get_internal(directory.to_str().unwrap())),
    );
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(loaded["compaction"]["auto"], true);
    assert_eq!(loaded["compaction"]["prune"], true);
}

#[test]
fn user_disable_env_vars_apply_when_the_managed_config_sets_no_compaction() {
    let _guard = lock_managed_env();
    let directory = compaction_dir("unmanaged");
    let loaded = with_managed_config(r#"{"command":{}}"#, "compaction-absent", || {
        with_compaction_env(|| config_get_internal(directory.to_str().unwrap()))
    });
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(loaded["compaction"]["auto"], false);
    assert_eq!(loaded["compaction"]["prune"], false);
}

#[test]
fn a_partially_managed_compaction_block_locks_only_the_fields_it_sets() {
    let _guard = lock_managed_env();
    let directory = compaction_dir("partial");
    let loaded = with_managed_config(
        r#"{"compaction":{"auto":true}}"#,
        "compaction-partial",
        || with_compaction_env(|| config_get_internal(directory.to_str().unwrap())),
    );
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(loaded["compaction"]["auto"], true);
    assert_eq!(loaded["compaction"]["prune"], false);
}

#[test]
fn managed_skill_paths_reads_the_paths_array_from_managed_config() {
    let _guard = lock_managed_env();
    let paths = with_managed_config(
        r#"{"skills": {"paths": ["/tmp/some/managed/skills/dir"]}}"#,
        "skill-paths",
        managed_skill_paths,
    );
    assert_eq!(paths, vec![String::from("/tmp/some/managed/skills/dir")]);
}

#[test]
fn managed_skill_paths_is_empty_without_managed_config() {
    let _guard = lock_managed_env();
    let dir = std::env::temp_dir().join("ellmgate-config-get-skill-paths-test-empty");
    std::fs::create_dir_all(&dir).expect("create empty managed test dir");
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let paths = managed_skill_paths();
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
    assert!(paths.is_empty());
}

#[test]
fn managed_permission_override_returns_none_without_managed_config() {
    let _guard = lock_managed_env();
    let dir = std::env::temp_dir().join("ellmgate-config-get-managed-test-empty");
    std::fs::create_dir_all(&dir).expect("create empty managed test dir");
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    assert_eq!(managed_permission_override(), None);
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn managed_permission_override_reads_admin_console_policy() {
    let _guard = lock_managed_env();
    let permission = with_managed_config(
        r#"{"permission": {"bash": {"rm -rf *": "deny"}}}"#,
        "override",
        managed_permission_override,
    );
    assert_eq!(permission, Some(json!({"bash": {"rm -rf *": "deny"}})));
}

#[test]
fn reported_permission_matches_enforcement_under_managed_policy() {
    let local = json!({ "bash": "allow", "edit": "allow", "webfetch": "deny" });
    let overrides = json!({ "bash": "allow", "read": "ask" });
    let managed = json!({ "bash": "deny" });
    assert_eq!(
        reported_permission(local.clone(), Some(overrides.clone()), Some(managed)),
        json!({ "webfetch": "deny", "bash": "deny" })
    );
    assert_eq!(
        reported_permission(local, Some(overrides), None),
        json!({ "webfetch": "deny" })
    );
}

#[test]
fn a_local_permission_environment_override_cannot_unmask_a_managed_deny() {
    let _guard = lock_managed_env();
    unsafe { std::env::set_var("ELLMGATE_PERMISSION", r#"{"bash":"allow","edit":"allow"}"#) };
    let result = with_managed_config(
        r#"{"permission": {"bash": "deny"}}"#,
        "env-override",
        || config_get_internal("/tmp/ellmgate-config-get-managed-env-override"),
    );
    unsafe { std::env::remove_var("ELLMGATE_PERMISSION") };
    assert_eq!(result["permission"]["bash"], json!("deny"));
    assert!(result["permission"].get("edit").is_none());
}

#[test]
fn config_get_internal_merges_managed_permission_over_local() {
    let _guard = lock_managed_env();
    let result = with_managed_config(r#"{"permission": {"bash": "deny"}}"#, "internal", || {
        config_get_internal("/tmp/ellmgate-config-get-managed-test-directory")
    });
    assert_eq!(
        result.get("permission").and_then(|p| p.get("bash")),
        Some(&json!("deny"))
    );
}

#[test]
fn managed_tool_output_redaction_is_on_only_when_the_admin_console_delivers_it() {
    let _guard = lock_managed_env();
    let on = with_managed_config(
        r#"{"dlp": {"redactToolOutputSecrets": true}}"#,
        "dlp-on",
        managed_redact_tool_output_secrets,
    );
    let off = with_managed_config(
        r#"{"dlp": {"redactToolOutputSecrets": false}}"#,
        "dlp-off",
        managed_redact_tool_output_secrets,
    );
    let absent = with_managed_config(
        r#"{"command": {}}"#,
        "dlp-absent",
        managed_redact_tool_output_secrets,
    );
    let legacy = with_managed_config(
        r#"{"webSearch": {"blockUploadSecrets": true}}"#,
        "dlp-legacy",
        managed_redact_tool_output_secrets,
    );
    assert!(on);
    assert!(!off);
    assert!(!absent);
    assert!(!legacy);
}

#[test]
fn a_local_config_cannot_switch_tool_output_redaction_under_a_managed_deployment() {
    let _guard = lock_managed_env();
    let directory =
        std::env::temp_dir().join(format!("ellmgate-dlp-authority-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(
        directory.join("ellmgate.json"),
        r#"{"dlp":{"redactToolOutputSecrets":false}}"#,
    )
    .unwrap();
    let directory_name = directory.to_str().unwrap().to_string();
    let result = with_managed_config(
        r#"{"dlp": {"redactToolOutputSecrets": true}}"#,
        "dlp-authority",
        || config_get_internal(&directory_name),
    );
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(result["dlp"]["redactToolOutputSecrets"], json!(true));
}
