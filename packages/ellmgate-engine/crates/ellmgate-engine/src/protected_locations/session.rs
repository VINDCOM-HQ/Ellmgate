use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use super::Environment;
use super::installed::installed_program_entries;

const SESSION_CACHE_LIMIT: usize = 4096;

type EnvironmentCache = HashMap<String, (String, Arc<Environment>, u64)>;
static CACHE_ORDER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

static ENVIRONMENTS: OnceLock<Mutex<EnvironmentCache>> = OnceLock::new();

fn environments() -> std::sync::MutexGuard<'static, EnvironmentCache> {
    ENVIRONMENTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn begin_turn(session_id: &str) {
    environments().remove(session_id);
}

pub(super) fn private_folders() -> Vec<PathBuf> {
    let mut folders = engine_folders();
    folders.push(crate::config::user_layout().managed);
    folders.push(crate::config::state_dir());
    folders.extend(crate::enrollment::console::managed_dir());
    folders.extend(crate::enrollment::console::provisioned_dir());
    folders.extend(installed_program_entries());
    folders.push(crate::config::harness_checks_dir());
    folders
}

pub(crate) fn for_session(session_id: &str, workspace: &str) -> Arc<Environment> {
    if let Some((seen, env, _)) = environments().get(session_id)
        && seen == workspace
    {
        return env.clone();
    }
    let env = Arc::new(Environment::new(
        std::env::consts::OS,
        PathBuf::from(crate::config::home()),
        std::env::vars().collect(),
        private_folders(),
        PathBuf::from(workspace),
    ));
    let mut cache = environments();
    if cache.len() >= SESSION_CACHE_LIMIT
        && let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, (_, _, order))| *order)
            .map(|(key, _)| key.clone())
    {
        cache.remove(&oldest);
    }
    let order = CACHE_ORDER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    cache.insert(
        session_id.to_string(),
        (workspace.to_string(), env.clone(), order),
    );
    env
}

fn engine_folders() -> Vec<PathBuf> {
    let layout = crate::config::user_layout();
    let mut folders = vec![
        layout.storage,
        layout.secure,
        layout.state,
        layout.logs,
        layout.cache,
        layout.prefs,
    ];
    if let Ok(logs) = ellmgate_local_storage::layout::machine_logs_dir() {
        folders.push(logs);
    }
    folders
}
