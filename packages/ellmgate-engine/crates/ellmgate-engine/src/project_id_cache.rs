use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::SystemTime;

const FILE_NAME: &str = "ellmgate";
const REMEMBERED_LIMIT: usize = 256;

type Remembered = HashMap<PathBuf, (SystemTime, String)>;

static REMEMBERED: LazyLock<Mutex<Remembered>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) struct IdCache {
    common_dir: PathBuf,
    file: PathBuf,
}

fn accepted(candidate: &str) -> Option<String> {
    let trimmed = candidate.trim();
    crate::ids::IdKind::Project
        .accepts(trimmed)
        .then(|| trimmed.to_string())
}

#[cfg(test)]
fn persist_allowed(file: &Path) -> bool {
    let file = dunce::simplified(file);
    let temp = std::env::temp_dir();
    [Some(temp.clone()), dunce::canonicalize(&temp).ok()]
        .into_iter()
        .flatten()
        .any(|base| file.starts_with(dunce::simplified(&base)))
}

#[cfg(not(test))]
fn persist_allowed(_file: &Path) -> bool {
    true
}

impl IdCache {
    pub(crate) fn for_marker(marker: &Path) -> Option<Self> {
        let worktree = marker.parent()?;
        let git_dir = crate::git_path::git_dir(marker, worktree)?;
        let common_dir = crate::git_path::common_dir(&git_dir);
        let file = common_dir.join(FILE_NAME);
        Some(Self { common_dir, file })
    }

    pub(crate) fn read(&self) -> Option<String> {
        self.read_file().or_else(|| self.recall())
    }

    pub(crate) fn write(&self, id: &str) {
        self.remember(id);
        self.persist(id);
    }

    fn read_file(&self) -> Option<String> {
        accepted(&std::fs::read_to_string(&self.file).ok()?)
    }

    fn fingerprint(&self) -> Option<SystemTime> {
        std::fs::metadata(self.common_dir.join("config"))
            .and_then(|metadata| metadata.modified())
            .ok()
    }

    fn recall(&self) -> Option<String> {
        let fingerprint = self.fingerprint()?;
        let remembered = REMEMBERED.lock().unwrap_or_else(PoisonError::into_inner);
        remembered
            .get(&self.common_dir)
            .filter(|(seen, _)| *seen == fingerprint)
            .map(|(_, id)| id.clone())
    }

    fn remember(&self, id: &str) {
        let Some(fingerprint) = self.fingerprint() else {
            return;
        };
        let mut remembered = REMEMBERED.lock().unwrap_or_else(PoisonError::into_inner);
        if remembered.len() >= REMEMBERED_LIMIT && !remembered.contains_key(&self.common_dir) {
            remembered.clear();
        }
        remembered.insert(self.common_dir.clone(), (fingerprint, id.to_string()));
    }

    fn persist(&self, id: &str) {
        if !self.common_dir.join("config").is_file() || !persist_allowed(&self.file) {
            return;
        }
        if std::fs::symlink_metadata(&self.file).is_ok_and(|metadata| !metadata.is_file()) {
            return;
        }
        if let Err(error) = std::fs::write(&self.file, format!("{id}\n")) {
            tracing::debug!(kind = ?error.kind(), "project id cache was not written");
        }
    }
}

#[cfg(test)]
#[path = "project_id_cache_tests.rs"]
mod tests;
