use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(crate) const MAX_RECENT_BACKUPS: usize = 10;
const STATE_VERSION: u32 = 1;
const STATE_FILE: &str = "state.json";
const STATE_LOCK_FILE: &str = "state.lock";
const AUDIT_FILE: &str = "audit.jsonl";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupEntry {
    pub sha256: String,
    pub path: String,
    pub created_at: u64,
    #[serde(default)]
    pub original: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepoState {
    pub root: String,
    pub written_sha256: String,
    pub template_name: String,
    pub written_at: u64,
    #[serde(default)]
    pub backups: Vec<BackupEntry>,
}

impl RepoState {
    pub(crate) fn from_value(value: &serde_json::Value) -> Option<Self> {
        serde_json::from_value(value.clone()).ok()
    }

    pub(crate) fn to_api(&self) -> ellmgate_engine_api::workspace::RepositoryInstructionsState {
        use ellmgate_engine_api::Timestamp;
        use ellmgate_engine_api::workspace::{InstructionsBackup, RepositoryInstructionsState};
        RepositoryInstructionsState {
            root: self.root.clone(),
            written_sha256: self.written_sha256.clone(),
            template_name: self.template_name.clone(),
            written_at: Timestamp::from_millis(self.written_at),
            backups: self
                .backups
                .iter()
                .map(|backup| InstructionsBackup {
                    sha256: backup.sha256.clone(),
                    path: backup.path.clone(),
                    created_at: Timestamp::from_millis(backup.created_at),
                    original: backup.original,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncState {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub repos: BTreeMap<String, RepoState>,
}

#[derive(Debug, Clone)]
pub(crate) struct Layout {
    root: PathBuf,
}

impl Layout {
    pub(crate) fn new(data_root: &Path) -> Self {
        Self {
            root: data_root.join("agents-md"),
        }
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn state_file(&self) -> PathBuf {
        self.root.join(STATE_FILE)
    }

    pub(crate) fn locks_dir(&self) -> PathBuf {
        self.root.join("locks")
    }

    pub(crate) fn repo_lock_file(&self, repo_key: &str) -> PathBuf {
        self.locks_dir().join(format!("{repo_key}.lock"))
    }

    pub(crate) fn backup_dir(&self, repo_key: &str) -> PathBuf {
        self.root.join("backups").join(repo_key)
    }

    pub(crate) fn audit_file(&self) -> PathBuf {
        self.root.join(AUDIT_FILE)
    }
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(crate) fn repo_key_for(root: &str, case_insensitive: bool) -> String {
    let unified = if case_insensitive {
        root.replace('\\', "/").to_lowercase()
    } else {
        root.to_string()
    };
    let trimmed = unified.trim_end_matches('/');
    let canonical = if trimmed.is_empty() { "/" } else { trimmed };
    sha256_hex(canonical.as_bytes())
}

pub(crate) fn repo_key(root: &Path) -> String {
    repo_key_for(&root.to_string_lossy(), cfg!(windows))
}

pub(crate) fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
    crate::provision::secure_dir_mode(dir);
    Ok(())
}

fn open_private(path: &Path, create_new: bool) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true);
    if create_new {
        options.create_new(true);
    } else {
        options.create(true).truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

pub(crate) fn temp_sibling(path: &Path) -> PathBuf {
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    path.with_file_name(format!(
        ".{name}.{}.{counter}.ellmgate-tmp",
        std::process::id()
    ))
}

pub(crate) fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = temp_sibling(path);
    let written = open_private(&temp, true).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Could not write {}: {error}", path.display()));
    }
    crate::provision::secure_file_mode(&temp);
    std::fs::rename(&temp, path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("Could not persist {}: {error}", path.display())
    })
}

pub(crate) struct FileLock {
    _file: File,
}

pub(crate) fn lock_exclusive(path: &Path) -> Result<FileLock, String> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(path)
        .map_err(|error| format!("Could not open lock {}: {error}", path.display()))?;
    file.lock()
        .map_err(|error| format!("Could not lock {}: {error}", path.display()))?;
    Ok(FileLock { _file: file })
}

pub(crate) fn load(layout: &Layout) -> SyncState {
    let Ok(raw) = std::fs::read_to_string(layout.state_file()) else {
        return SyncState::default();
    };
    match serde_json::from_str::<SyncState>(&raw) {
        Ok(state) => state,
        Err(error) => {
            tracing::warn!(error = %error, "AGENTS.md sync state was unreadable; starting afresh");
            SyncState::default()
        }
    }
}

fn save(layout: &Layout, state: &SyncState) -> Result<(), String> {
    ensure_private_dir(layout.root())?;
    let stamped = SyncState {
        version: STATE_VERSION,
        repos: state.repos.clone(),
    };
    let content = serde_json::to_vec_pretty(&stamped).map_err(|error| error.to_string())?;
    write_private_atomic(&layout.state_file(), &content)
}

pub(crate) fn update<F>(layout: &Layout, change: F) -> Result<SyncState, String>
where
    F: FnOnce(&SyncState) -> SyncState,
{
    let _lock = lock_exclusive(&layout.locks_dir().join(STATE_LOCK_FILE))?;
    let current = load(layout);
    let next = change(&current);
    if next != current {
        save(layout, &next)?;
    }
    Ok(next)
}

pub(crate) fn with_repo(state: &SyncState, key: &str, repo: RepoState) -> SyncState {
    let mut repos = state.repos.clone();
    repos.insert(key.to_string(), repo);
    SyncState {
        version: state.version,
        repos,
    }
}

pub(crate) fn without_repo(state: &SyncState, key: &str) -> SyncState {
    let repos = state
        .repos
        .iter()
        .filter(|(existing, _)| existing.as_str() != key)
        .map(|(existing, repo)| (existing.clone(), repo.clone()))
        .collect();
    SyncState {
        version: state.version,
        repos,
    }
}

pub(crate) fn retain_backups(
    backups: &[BackupEntry],
    added: BackupEntry,
) -> (Vec<BackupEntry>, Vec<BackupEntry>) {
    let marked = BackupEntry {
        original: backups.is_empty(),
        ..added
    };
    let originals: Vec<BackupEntry> = backups
        .iter()
        .chain(std::iter::once(&marked))
        .filter(|entry| entry.original)
        .cloned()
        .collect();
    let recent: Vec<BackupEntry> = backups
        .iter()
        .chain(std::iter::once(&marked))
        .filter(|entry| !entry.original)
        .cloned()
        .collect();
    let overflow = recent.len().saturating_sub(MAX_RECENT_BACKUPS);
    let pruned = recent[..overflow].to_vec();
    let kept = originals
        .into_iter()
        .chain(recent[overflow..].iter().cloned())
        .collect();
    (kept, pruned)
}

pub(crate) fn append_audit(layout: &Layout, entry: &serde_json::Value, max_bytes: u64) {
    if ensure_private_dir(layout.root()).is_err() {
        return;
    }
    let path = layout.audit_file();
    let oversized = std::fs::metadata(&path)
        .map(|meta| meta.len() >= max_bytes)
        .unwrap_or(false);
    if oversized {
        let _ = std::fs::rename(&path, path.with_extension("jsonl.1"));
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Ok(mut file) = options.open(&path) {
        let _ = writeln!(file, "{entry}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(sha: &str, at: u64) -> BackupEntry {
        BackupEntry {
            sha256: sha.to_string(),
            path: format!("/b/{sha}"),
            created_at: at,
            original: false,
        }
    }

    #[test]
    fn the_first_backup_is_the_original_and_is_kept_forever() {
        let (first, pruned) = retain_backups(&[], entry("a", 1));
        assert!(pruned.is_empty());
        assert!(first[0].original);
        let state = (2..=15).fold(first, |kept, at| {
            retain_backups(&kept, entry(&format!("s{at}"), at)).0
        });
        assert_eq!(state.len(), 1 + MAX_RECENT_BACKUPS);
        assert_eq!(state[0].sha256, "a");
        assert!(state[0].original);
        assert_eq!(state.last().map(|e| e.sha256.as_str()), Some("s15"));
        assert!(state.iter().all(|e| e.sha256 != "s5"));
    }

    #[test]
    fn pruning_reports_the_oldest_recent_backups() {
        let start = (0..=MAX_RECENT_BACKUPS as u64).fold(Vec::new(), |kept, at| {
            retain_backups(&kept, entry(&format!("s{at}"), at)).0
        });
        let (_, pruned) = retain_backups(&start, entry("new", 99));
        assert_eq!(pruned.len(), 1);
        assert_eq!(pruned[0].sha256, "s1");
    }

    #[test]
    fn repo_keys_fold_case_and_separators_only_when_case_insensitive() {
        assert_eq!(
            repo_key_for("C:\\Work\\Repo", true),
            repo_key_for("c:/work/repo/", true)
        );
        assert_ne!(
            repo_key_for("/work/Repo", false),
            repo_key_for("/work/repo", false)
        );
        assert_eq!(
            repo_key_for("/work/repo/", false),
            repo_key_for("/work/repo", false)
        );
        assert_eq!(repo_key_for("/a", false).len(), 64);
    }

    #[cfg(windows)]
    #[test]
    fn windows_repo_keys_ignore_case() {
        assert_eq!(
            repo_key(Path::new("C:\\Work\\Repo")),
            repo_key(Path::new("c:\\work\\repo"))
        );
    }

    #[test]
    fn state_round_trips_through_an_atomic_private_write() {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-agents-md-state-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let layout = Layout::new(&dir);
        let repo = RepoState {
            root: String::from("/r"),
            written_sha256: String::from("x"),
            template_name: String::from("t"),
            written_at: 1,
            backups: Vec::new(),
        };
        let saved = update(&layout, |state| with_repo(state, "k", repo.clone()));
        assert!(saved.is_ok());
        assert_eq!(load(&layout).repos.get("k"), Some(&repo));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(layout.state_file())
                .map(|meta| meta.permissions().mode() & 0o777)
                .unwrap_or(0);
            assert_eq!(mode, 0o600);
        }
        let removed = update(&layout, |state| without_repo(state, "k"));
        assert!(removed.is_ok());
        assert!(load(&layout).repos.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
