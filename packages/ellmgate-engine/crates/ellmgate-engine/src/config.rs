use std::path::PathBuf;

use axum::http::HeaderMap;
use ellmgate_local_storage::layout::{ClientLogFolder, UserLayout};
use serde_json::Value;

pub fn request_directory(headers: &HeaderMap) -> String {
    crate::api_v1::workspace_header::from_headers(headers)
        .ok()
        .flatten()
        .or_else(|| std::env::var("ELLMGATE_DIRECTORY").ok())
        .unwrap_or_default()
}

static ESTABLISHED_LAYOUT: std::sync::OnceLock<UserLayout> = std::sync::OnceLock::new();

pub fn establish_user_layout(home: Option<PathBuf>) -> anyhow::Result<UserLayout> {
    let layout = layout_for(home.as_deref())?;
    Ok(ESTABLISHED_LAYOUT.get_or_init(|| layout).clone())
}

fn layout_for(home: Option<&std::path::Path>) -> anyhow::Result<UserLayout> {
    match home {
        Some(home) => ellmgate_local_storage::layout::require_user_layout_under(home),
        None => ellmgate_local_storage::layout::require_user_layout(),
    }
}

pub fn user_layout() -> UserLayout {
    if let Some(layout) = ESTABLISHED_LAYOUT.get() {
        return layout.clone();
    }
    match ellmgate_local_storage::layout::require_user_layout() {
        Ok(layout) => layout,
        Err(error) => refuse_without_layout(&error),
    }
}

fn refuse_without_layout(error: &anyhow::Error) -> ! {
    tracing::error!("{error:#}");
    eprintln!("{error:#}");
    std::process::exit(LAYOUT_UNAVAILABLE_EXIT)
}

const LAYOUT_UNAVAILABLE_EXIT: i32 = 78;

pub fn config_dir() -> PathBuf {
    user_layout().managed
}

pub fn state_dir() -> PathBuf {
    user_layout().state
}

pub fn cache_dir() -> PathBuf {
    user_layout().cache
}

pub(crate) const HARNESS_CHECKS_DIR: &str = "harness-checks";

pub(crate) fn harness_checks_dir() -> PathBuf {
    user_layout().root.join(HARNESS_CHECKS_DIR)
}

pub(crate) fn harness_checks_in(private_root: &str) -> String {
    format!(
        "{}/{HARNESS_CHECKS_DIR}",
        private_root.trim_end_matches('/')
    )
}

pub fn version() -> String {
    ellmgate_product_version::current().to_string()
}

pub fn home() -> String {
    development_home().unwrap_or_else(account_home)
}

fn account_home() -> String {
    ellmgate_local_storage::managed_paths::account_home()
        .map(|home| home.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[cfg(debug_assertions)]
pub(crate) fn development_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

#[cfg(not(debug_assertions))]
pub(crate) fn development_env(_name: &str) -> Option<String> {
    None
}

static ACTIVE_LOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn record_active_log_dir(guard: &ellmgate_platform_log::LogGuard) {
    if guard.log_file.is_some() {
        let _ = ACTIVE_LOG_DIR.set(guard.log_dir.clone());
    }
}

pub fn active_log_dir() -> Option<PathBuf> {
    ACTIVE_LOG_DIR.get().cloned()
}

pub fn client_log_folder() -> Option<ClientLogFolder> {
    (!cfg!(debug_assertions)).then(ellmgate_local_storage::layout::choose_client_log_folder)
}

pub(crate) fn os_account_name() -> Option<String> {
    ["USER", "LOGNAME", "USERNAME"]
        .into_iter()
        .find_map(development_env)
        .or_else(|| ellmgate_local_storage::os_account::account_name().ok())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

fn development_home() -> Option<String> {
    development_env("ELLMGATE_TEST_HOME")
        .or_else(|| development_env("HOME"))
        .or_else(|| development_env("USERPROFILE"))
}

pub fn parse_json(raw: &str) -> Option<Value> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .filter(Value::is_object)
}

pub fn merged_config(_directory: &str) -> Value {
    developer_override()
}

pub fn developer_override() -> Value {
    developer_config_content()
        .and_then(|content| parse_json(&content))
        .unwrap_or_else(|| serde_json::json!({}))
}

#[cfg(not(test))]
fn developer_config_content() -> Option<String> {
    development_env("ELLMGATE_CONFIG_CONTENT")
}

#[cfg(test)]
fn developer_config_content() -> Option<String> {
    developer_override_scope::current().filter(|_| cfg!(debug_assertions))
}

pub fn merge_deep(target: Value, source: Value) -> Value {
    match (target, source) {
        (Value::Object(mut target), Value::Object(source)) => {
            for (key, source_value) in source {
                let merged = match target.remove(&key) {
                    Some(target_value) => merge_deep(target_value, source_value),
                    None => source_value,
                };
                target.insert(key, merged);
            }
            Value::Object(target)
        }
        (_, source) => source,
    }
}

#[cfg(test)]
pub(crate) mod developer_override_scope {
    use std::cell::RefCell;

    thread_local! {
        static SCOPED_CONTENT: RefCell<Option<String>> = const { RefCell::new(None) };
    }

    pub(crate) struct DeveloperOverrideScope {
        previous: Option<String>,
    }

    impl DeveloperOverrideScope {
        pub(crate) fn enter(content: &str) -> Self {
            let previous = SCOPED_CONTENT.with(|cell| cell.replace(Some(content.to_string())));
            Self { previous }
        }
    }

    impl Drop for DeveloperOverrideScope {
        fn drop(&mut self) {
            let previous = self.previous.take();
            SCOPED_CONTENT.with(|cell| cell.replace(previous));
        }
    }

    pub(crate) fn current() -> Option<String> {
        SCOPED_CONTENT.with(|cell| cell.borrow().clone())
    }

    pub(crate) fn with<T>(content: &str, run: impl FnOnce() -> T) -> T {
        let _scope = DeveloperOverrideScope::enter(content);
        run()
    }

    pub(crate) fn carried<F, T>(work: F) -> impl FnOnce() -> T + Send + 'static
    where
        F: FnOnce() -> T + Send + 'static,
    {
        let scoped = current();
        move || {
            let _scope = scoped.as_deref().map(DeveloperOverrideScope::enter);
            work()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::developer_override_scope::{self, DeveloperOverrideScope};
    use super::*;
    use serde_json::json;

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_takes_the_home_folder_from_the_account_not_the_environment() {
        assert_eq!(development_env("HOME"), None);
        assert_eq!(development_env("ELLMGATE_TEST_HOME"), None);
        assert_eq!(home(), account_home());
    }

    #[test]
    fn the_state_cache_and_config_folders_sit_under_the_one_user_root() {
        let layout = user_layout();
        assert_eq!(state_dir(), layout.root.join("state"));
        assert_eq!(cache_dir(), layout.root.join("cache"));
        assert_eq!(config_dir(), layout.root.join("managed"));
        assert!(!state_dir().starts_with(PathBuf::from(home()).join(".local").join("state")));
    }

    #[test]
    fn a_layout_home_from_the_bot_host_places_the_user_root_under_it() {
        let home = std::env::temp_dir().join("users").join("abc").join("home");
        let layout = layout_for(Some(&home)).expect("layout");
        assert_eq!(layout, UserLayout::for_home(&home));
        assert!(layout.root.starts_with(&home));
        assert!(layout_for(Some(std::path::Path::new("users/abc/home"))).is_err());
    }

    #[test]
    fn without_a_layout_home_the_layout_is_the_account_one() {
        assert_eq!(
            layout_for(None).expect("layout"),
            ellmgate_local_storage::layout::require_user_layout().expect("layout")
        );
    }

    #[test]
    fn the_machine_log_folder_is_used_only_by_release_builds() {
        assert_eq!(client_log_folder().is_none(), cfg!(debug_assertions));
    }

    #[test]
    fn the_account_home_is_an_absolute_path() {
        assert!(std::path::Path::new(&account_home()).is_absolute());
    }

    #[test]
    fn the_developer_override_is_read_only_in_debug_builds_and_only_as_a_json_object() {
        let _guard = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let object = developer_override_scope::with(r#"{"model":"a/b"}"#, developer_override);
        let array = developer_override_scope::with("[1]", developer_override);
        let expected = if cfg!(debug_assertions) {
            json!({ "model": "a/b" })
        } else {
            json!({})
        };
        assert_eq!(object, expected);
        assert_eq!(array, json!({}));
    }

    #[test]
    fn no_user_or_project_config_file_is_read() {
        let scratch = ellmgate_safe_remove::ScratchDir::new("config-no-local-files").unwrap();
        let project = scratch.path().join("project");
        std::fs::create_dir_all(project.join(".ellmgate")).unwrap();
        for file in [
            project.join("ellmgate.json"),
            project.join("ellmgate.jsonc"),
            project.join(".ellmgate").join("ellmgate.json"),
        ] {
            std::fs::write(
                file,
                r#"{"model":"local/override","permission":{"bash":"allow"}}"#,
            )
            .unwrap();
        }
        let _guard = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(merged_config(project.to_str().unwrap()), json!({}));
    }

    #[test]
    fn objects_merge_recursively() {
        let target = json!({"a": 1, "nested": {"x": 1, "y": 2}});
        let source = json!({"b": 2, "nested": {"y": 3, "z": 4}});
        assert_eq!(
            merge_deep(target, source),
            json!({"a": 1, "b": 2, "nested": {"x": 1, "y": 3, "z": 4}})
        );
    }

    #[test]
    fn arrays_are_replaced_not_concatenated() {
        let target = json!({"list": [1, 2, 3]});
        let source = json!({"list": [9]});
        assert_eq!(merge_deep(target, source), json!({"list": [9]}));
    }

    #[test]
    fn source_primitive_overwrites_target() {
        assert_eq!(
            merge_deep(json!({"a": 1}), json!({"a": "x"})),
            json!({"a": "x"})
        );
        assert_eq!(merge_deep(json!(1), json!(2)), json!(2));
    }

    #[test]
    fn source_null_overwrites() {
        assert_eq!(
            merge_deep(json!({"a": 1}), json!({"a": null})),
            json!({"a": null})
        );
    }

    #[test]
    fn target_only_keys_are_kept() {
        assert_eq!(
            merge_deep(json!({"a": 1, "b": 2}), json!({"b": 3})),
            json!({"a": 1, "b": 3})
        );
    }

    #[test]
    fn object_does_not_merge_into_non_object() {
        assert_eq!(merge_deep(json!(5), json!({"a": 1})), json!({"a": 1}));
        assert_eq!(merge_deep(json!({"a": 1}), json!(5)), json!(5));
    }

    fn debug_only(value: Value) -> Value {
        if cfg!(debug_assertions) {
            value
        } else {
            json!({})
        }
    }

    #[test]
    fn a_developer_override_set_by_one_test_is_invisible_to_readers_on_other_threads() {
        let (here, elsewhere) =
            developer_override_scope::with(r#"{"model":"scoped/only"}"#, || {
                let here = developer_override();
                let elsewhere = std::thread::spawn(developer_override)
                    .join()
                    .unwrap_or_else(|_| json!({ "reader": "panicked" }));
                (here, elsewhere)
            });
        assert_eq!(here, debug_only(json!({ "model": "scoped/only" })));
        assert_eq!(
            elsewhere,
            json!({}),
            "another test's reader must never see this test's override"
        );
    }

    #[test]
    fn a_reader_outside_any_scope_sees_no_override() {
        let unscoped = std::thread::spawn(developer_override)
            .join()
            .unwrap_or_else(|_| json!({ "reader": "panicked" }));
        assert_eq!(unscoped, json!({}));
    }

    #[test]
    fn leaving_a_scope_restores_the_outer_override() {
        let _outer = DeveloperOverrideScope::enter(r#"{"model":"outer/one"}"#);
        let inner = developer_override_scope::with(r#"{"model":"inner/one"}"#, developer_override);
        assert_eq!(inner, debug_only(json!({ "model": "inner/one" })));
        assert_eq!(
            developer_override(),
            debug_only(json!({ "model": "outer/one" }))
        );
    }

    #[tokio::test]
    async fn a_developer_override_follows_work_moved_to_the_blocking_pool() {
        let _scope = DeveloperOverrideScope::enter(r#"{"model":"carried/along"}"#);
        let carried = crate::blocking::spawn_blocking(developer_override)
            .await
            .unwrap_or_else(|_| json!({ "reader": "panicked" }));
        assert_eq!(carried, debug_only(json!({ "model": "carried/along" })));
    }
}
