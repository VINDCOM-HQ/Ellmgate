use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use ellmgate_local_storage::{Binding, SecureStore};
use ellmgate_tui_core::config::AuthConfig;
use ellmgate_tui_core::tokens::UserTokens;

const RECENT_CAP: usize = 8;

pub const PREFS_SCHEMA: u64 = 1;
pub const HISTORY_KEY: &str = "history";
pub const DRAFTS_KEY: &str = "drafts";

#[derive(Clone)]
pub struct SensitiveScope {
    deployment: String,
    namespace: String,
}

impl SensitiveScope {
    pub fn resolve(config: &AuthConfig, tokens: &UserTokens) -> Result<Self> {
        let binding = sensitive_binding(config, tokens)?;
        let namespace = binding.namespace()?;
        Ok(Self {
            deployment: config.admin_console_url.clone(),
            namespace,
        })
    }

    fn store(&self) -> Result<SecureStore> {
        ellmgate_tui_core::user_storage::open_user_store(&self.deployment)
    }
}

fn sensitive_binding(config: &AuthConfig, tokens: &UserTokens) -> Result<Binding> {
    let claims = tokens
        .id_token
        .as_deref()
        .and_then(ellmgate_tui_core::jwt::claims)
        .ok_or_else(|| anyhow::anyhow!("sign-in identity claims are unavailable"))?;
    let read = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| claims.get(*key).and_then(|value| value.as_str()))
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let deployment = config.admin_console_url.trim().trim_end_matches('/');
    if deployment.is_empty() {
        anyhow::bail!("sign-in deployment binding is unavailable");
    }
    let tenant_id = format!("deployment:{deployment}");
    let issuer = read(&["iss"])
        .or_else(|| config.discovery_url.clone())
        .unwrap_or_else(|| config.admin_console_url.clone());
    let subject =
        read(&["sub"]).ok_or_else(|| anyhow::anyhow!("sign-in subject binding is unavailable"))?;
    Binding::enterprise(tenant_id, issuer, subject)
}

#[derive(Default, Clone)]
pub struct Prefs {
    pub recent_models: Vec<(String, String)>,
    pub favorite_models: Vec<(String, String)>,
    pub theme: Option<String>,
    pub status_hidden: Vec<String>,
}

impl Prefs {
    pub fn push_recent(&mut self, provider: &str, model: &str) {
        self.recent_models
            .retain(|(p, m)| !(p == provider && m == model));
        self.recent_models
            .insert(0, (provider.to_string(), model.to_string()));
        self.recent_models.truncate(RECENT_CAP);
    }

    pub fn is_favorite(&self, provider: &str, model: &str) -> bool {
        self.favorite_models
            .iter()
            .any(|(p, m)| p == provider && m == model)
    }

    pub fn toggle_favorite(&mut self, provider: &str, model: &str) -> bool {
        if self.is_favorite(provider, model) {
            self.favorite_models
                .retain(|(p, m)| !(p == provider && m == model));
            false
        } else {
            self.favorite_models
                .push((provider.to_string(), model.to_string()));
            true
        }
    }
}

const PREFS_FILE: &str = "tui-prefs.json";

fn prefs_dir() -> Option<PathBuf> {
    ellmgate_local_storage::layout::UserLayout::resolve()
        .ok()
        .map(|layout| layout.prefs)
}

pub fn prefs_path() -> Option<PathBuf> {
    prefs_dir().map(|dir| dir.join(PREFS_FILE))
}

fn legacy_prefs_path() -> Option<PathBuf> {
    if ellmgate_local_storage::layout::test_home().is_some() {
        return None;
    }
    ellmgate_local_storage::managed_paths::account_home()
        .ok()
        .map(|home| ellmgate_local_storage::layout::legacy_config_dir(&home).join(PREFS_FILE))
}

#[cfg(not(test))]
fn migrate_legacy_prefs(target: &Path) {
    if let Some(legacy) = legacy_prefs_path()
        && let Err(error) = ellmgate_local_storage::layout::migrate_legacy_entry(&legacy, target)
    {
        tracing::warn!(error = %format!("{error:#}"), "could not move earlier TUI preferences");
    }
}

#[cfg(test)]
fn migrate_legacy_prefs(_target: &Path) {}

fn load_sensitive_list(scope: &SensitiveScope, key: &str) -> Result<Vec<String>> {
    load_sensitive_list_from(&scope.store()?, &scope.namespace, key)
}

fn load_sensitive_list_from(
    store: &SecureStore,
    namespace: &str,
    key: &str,
) -> Result<Vec<String>> {
    Ok(store
        .read_json::<Vec<String>>(&["tui", namespace, key])?
        .unwrap_or_default())
}

fn save_sensitive_list(scope: &SensitiveScope, key: &str, contents: &str) -> Result<()> {
    let items: Vec<String> =
        serde_json::from_str(contents).context("sensitive TUI data is invalid")?;
    save_sensitive_list_to(&scope.store()?, &scope.namespace, key, &items)
}

fn save_sensitive_list_to(
    store: &SecureStore,
    namespace: &str,
    key: &str,
    items: &[String],
) -> Result<()> {
    store.write_json(&["tui", namespace, key], &items)
}

pub fn load_history(scope: &SensitiveScope) -> Result<Vec<String>> {
    load_sensitive_list(scope, HISTORY_KEY)
}

pub fn load_drafts(scope: &SensitiveScope) -> Result<Vec<String>> {
    load_sensitive_list(scope, DRAFTS_KEY)
}

pub fn save_history(scope: &SensitiveScope, contents: &str) -> Result<()> {
    save_sensitive_list(scope, HISTORY_KEY, contents)
}

pub fn save_drafts(scope: &SensitiveScope, contents: &str) -> Result<()> {
    save_sensitive_list(scope, DRAFTS_KEY, contents)
}

pub fn serialize_list(list: &[String]) -> String {
    serde_json::json!(list).to_string()
}

pub fn load() -> Prefs {
    match prefs_path() {
        Some(path) => {
            migrate_legacy_prefs(&path);
            load_from(&path, unix_seconds())
        }
        None => Prefs::default(),
    }
}

fn unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

pub fn load_from(path: &Path, now_seconds: u64) -> Prefs {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Prefs::default();
    };
    match parse(&text) {
        Some(prefs) => prefs,
        None => {
            let corrupt = path.with_file_name(format!("tui-prefs.corrupt-{now_seconds}.json"));
            if let Err(error) = std::fs::rename(path, &corrupt) {
                tracing::warn!(%error, "tui: could not set aside unreadable preferences");
            }
            Prefs::default()
        }
    }
}

pub fn write_atomic(path: &Path, contents: &str) -> Result<()> {
    let parent = path
        .parent()
        .context("preferences path has no parent folder")?;
    std::fs::create_dir_all(parent).context("could not create the preferences folder")?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .context("preferences path has no file name")?;
    let temp = parent.join(format!(".{file_name}.{}.tmp", std::process::id()));
    let written = std::fs::File::create(&temp)
        .and_then(|mut file| {
            file.write_all(contents.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&temp, path));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temp);
        return Err(error).context("could not save preferences");
    }
    Ok(())
}

fn parse(text: &str) -> Option<Prefs> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    if value.get("schema").and_then(serde_json::Value::as_u64) != Some(PREFS_SCHEMA) {
        return None;
    }
    let read = |key: &str| -> Vec<(String, String)> {
        value
            .get(key)
            .and_then(|list| list.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|pair| {
                        let provider = pair.get(0)?.as_str()?.to_string();
                        let model = pair.get(1)?.as_str()?.to_string();
                        Some((provider, model))
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    Some(Prefs {
        recent_models: read("recent_models"),
        favorite_models: read("favorite_models"),
        theme: value
            .get("theme")
            .and_then(|theme| theme.as_str())
            .map(str::to_string),
        status_hidden: value
            .get("status_hidden")
            .and_then(|list| list.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

pub fn serialize(prefs: &Prefs) -> String {
    let to_json = |pairs: &Vec<(String, String)>| {
        serde_json::Value::Array(
            pairs
                .iter()
                .map(|(provider, model)| serde_json::json!([provider, model]))
                .collect(),
        )
    };
    serde_json::json!({
        "schema": PREFS_SCHEMA,
        "recent_models": to_json(&prefs.recent_models),
        "favorite_models": to_json(&prefs.favorite_models),
        "theme": prefs.theme,
        "status_hidden": prefs.status_hidden,
    })
    .to_string()
}

#[cfg(test)]
mod config_dir_tests {
    use super::*;

    #[test]
    fn the_preferences_live_in_the_prefs_folder_of_the_user_root() {
        let layout = ellmgate_local_storage::layout::UserLayout::resolve().unwrap();
        assert_eq!(
            prefs_path(),
            Some(layout.root.join("prefs").join(PREFS_FILE))
        );
    }

    #[test]
    fn the_legacy_preferences_were_in_the_config_dotfolder() {
        let home = ellmgate_local_storage::managed_paths::account_home().unwrap();
        if ellmgate_local_storage::layout::test_home().is_none() {
            assert_eq!(
                legacy_prefs_path(),
                Some(home.join(".config").join("ellmgate").join(PREFS_FILE))
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_local_storage::Binding;

    #[test]
    fn push_recent_dedupes_and_caps_and_orders_most_recent_first() {
        let mut prefs = Prefs::default();
        for n in 0..10 {
            prefs.push_recent("p", &format!("m{n}"));
        }
        prefs.push_recent("p", "m3");
        assert_eq!(prefs.recent_models.len(), RECENT_CAP);
        assert_eq!(
            prefs.recent_models[0],
            (String::from("p"), String::from("m3"))
        );
    }

    #[test]
    fn toggle_favorite_flips_membership() {
        let mut prefs = Prefs::default();
        assert!(prefs.toggle_favorite("p", "m"));
        assert!(prefs.is_favorite("p", "m"));
        assert!(!prefs.toggle_favorite("p", "m"));
        assert!(!prefs.is_favorite("p", "m"));
    }

    #[test]
    fn string_list_serialization_round_trips() {
        let items = vec![String::from("first"), String::from("second")];
        let restored: Vec<String> = serde_json::from_str(&serialize_list(&items)).unwrap();
        assert_eq!(restored, items);
    }

    fn keyed_store(name: &str, key: u8) -> (PathBuf, SecureStore) {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-prefs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = SecureStore::open_with_key(
            dir.clone(),
            Binding::local("test-user".to_string()).unwrap(),
            [key; 32],
        )
        .unwrap();
        (dir, store)
    }

    #[test]
    fn two_signed_in_subjects_stay_separated_inside_the_shared_store() {
        let (dir, store) = keyed_store("subject-separation", 15);
        save_sensitive_list_to(
            &store,
            "namespace-a",
            "history",
            &["a's prompt".to_string()],
        )
        .unwrap();
        save_sensitive_list_to(
            &store,
            "namespace-b",
            "history",
            &["b's prompt".to_string()],
        )
        .unwrap();

        assert_eq!(
            load_sensitive_list_from(&store, "namespace-a", "history").unwrap(),
            vec!["a's prompt".to_string()]
        );
        assert_eq!(
            load_sensitive_list_from(&store, "namespace-b", "history").unwrap(),
            vec!["b's prompt".to_string()]
        );
        let raw = std::fs::read(dir.join("tui/namespace-a/history.json")).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("a's prompt"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sensitive_list_is_encrypted_and_round_trips() {
        let dir = std::env::temp_dir().join("ellmgate-prefs-encrypted-test");
        let _ = std::fs::remove_dir_all(&dir);
        let store = SecureStore::open_with_key(
            dir.clone(),
            Binding::local("test-user".to_string()).unwrap(),
            [9; 32],
        )
        .unwrap();
        let items = vec!["prompt with a secret".to_string()];
        save_sensitive_list_to(&store, "namespace-a", "history", &items).unwrap();
        let raw = std::fs::read(dir.join("tui/namespace-a/history.json")).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("prompt with a secret"));
        assert_eq!(
            load_sensitive_list_from(&store, "namespace-a", "history").unwrap(),
            items
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn serialize_then_parse_round_trips() {
        let mut prefs = Prefs::default();
        prefs.push_recent("anthropic", "opus");
        prefs.toggle_favorite("openai", "gpt-5");
        let restored = parse(&serialize(&prefs)).unwrap();
        assert_eq!(restored.recent_models, prefs.recent_models);
        assert_eq!(restored.favorite_models, prefs.favorite_models);
    }

    fn scratch_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-prefs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saved_preferences_carry_the_schema_number() {
        let value: serde_json::Value = serde_json::from_str(&serialize(&Prefs::default())).unwrap();
        assert_eq!(value["schema"], serde_json::json!(1));
        let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 5);
    }

    #[test]
    fn atomic_write_replaces_the_file_and_leaves_no_temp_file() {
        let dir = scratch_dir("atomic");
        let path = dir.join("tui-prefs.json");
        std::fs::write(&path, "old").unwrap();
        let prefs = Prefs {
            theme: Some(String::from("light")),
            ..Prefs::default()
        };
        write_atomic(&path, &serialize(&prefs)).unwrap();
        assert_eq!(load_from(&path, 1).theme.as_deref(), Some("light"));
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![String::from("tui-prefs.json")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unreadable_preferences_file_is_set_aside_and_defaults_are_used() {
        let dir = scratch_dir("corrupt");
        let path = dir.join("tui-prefs.json");
        std::fs::write(&path, "{ not json").unwrap();
        let prefs = load_from(&path, 1_700_000_000);
        assert!(prefs.theme.is_none() && prefs.recent_models.is_empty());
        assert!(!path.exists());
        assert!(dir.join("tui-prefs.corrupt-1700000000.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_preferences_file_without_the_current_schema_is_not_migrated() {
        let dir = scratch_dir("old-shape");
        let path = dir.join("tui-prefs.json");
        std::fs::write(&path, r#"{"theme":"light"}"#).unwrap();
        assert!(load_from(&path, 7).theme.is_none());
        assert!(dir.join("tui-prefs.corrupt-7.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_preferences_file_gives_defaults_and_creates_nothing() {
        let dir = scratch_dir("missing");
        let path = dir.join("tui-prefs.json");
        assert!(load_from(&path, 1).theme.is_none());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn drafts_live_under_their_own_key_and_nothing_reads_a_stash_key() {
        let (dir, store) = keyed_store("drafts-key", 18);
        store
            .write_json(&["tui", "namespace-a", "stash"], &vec!["old".to_string()])
            .unwrap();
        assert!(
            load_sensitive_list_from(&store, "namespace-a", DRAFTS_KEY)
                .unwrap()
                .is_empty()
        );
        save_sensitive_list_to(&store, "namespace-a", DRAFTS_KEY, &["kept".to_string()]).unwrap();
        assert_eq!(
            load_sensitive_list_from(&store, "namespace-a", "drafts").unwrap(),
            vec!["kept".to_string()]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
