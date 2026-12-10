use std::collections::{BTreeSet, HashMap};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Default)]
struct SessionLedger {
    written: BTreeSet<String>,
    unknown_write: bool,
    baselines: HashMap<String, Option<String>>,
}

static LEDGERS: OnceLock<Mutex<HashMap<String, SessionLedger>>> = OnceLock::new();

fn with_ledger<T>(session_id: &str, action: impl FnOnce(&mut SessionLedger) -> T) -> T {
    let mut guard = LEDGERS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    action(guard.entry(session_id.to_string()).or_default())
}

pub(crate) fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub(crate) fn normalise(cwd: &str, path: &str) -> String {
    let candidate = Path::new(path);
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        Path::new(cwd).join(candidate)
    };
    let resolved = dunce::canonicalize(&joined).unwrap_or_else(|_| lexical(&joined));
    let text = resolved.to_string_lossy().replace('\\', "/");
    let text = text.trim_end_matches('/').to_string();
    if cfg!(target_os = "windows") {
        text.to_lowercase()
    } else {
        text
    }
}

fn has_pattern(path: &str) -> bool {
    path.contains(['*', '?', '[', '{', '$', '%', '`'])
}

pub(crate) fn record(session_id: &str, cwd: &str, paths: &[String], unknown_write: bool) {
    let normalised: Vec<(String, bool)> = paths
        .iter()
        .map(|path| (normalise(cwd, path), has_pattern(path)))
        .collect();
    with_ledger(session_id, |ledger| {
        ledger.unknown_write |= unknown_write;
        for (path, pattern) in normalised {
            if pattern {
                ledger.unknown_write = true;
            } else {
                ledger.written.insert(path);
            }
        }
    });
}

pub(crate) fn written(session_id: &str, cwd: &str, path: &str) -> bool {
    let candidate = normalise(cwd, path);
    with_ledger(session_id, |ledger| {
        ledger.written.iter().any(|written| {
            candidate == *written
                || candidate
                    .strip_prefix(written.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    })
}

pub(crate) fn is_empty(session_id: &str) -> bool {
    with_ledger(session_id, |ledger| {
        ledger.written.is_empty() && !ledger.unknown_write
    })
}

pub(crate) fn baseline(session_id: &str, toplevel: &str) -> Option<Option<String>> {
    with_ledger(session_id, |ledger| ledger.baselines.get(toplevel).cloned())
}

pub(crate) fn set_baseline(session_id: &str, toplevel: &str, head: Option<String>) {
    with_ledger(session_id, |ledger| {
        ledger.baselines.entry(toplevel.to_string()).or_insert(head);
    });
}

#[cfg(test)]
pub(crate) fn forget(session_id: &str) {
    let mut guard = LEDGERS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.remove(session_id);
}
