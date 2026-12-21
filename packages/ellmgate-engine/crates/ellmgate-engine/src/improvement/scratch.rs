use std::path::PathBuf;

use ellmgate_safe_remove::ScratchDir;

use crate::storage::Storage;
use crate::tree_capture::{Materialised, ScratchChange, ScratchRefusal};

const WORKTREE_DIR: &str = "worktree";
const IMPROVEMENT_DIR: &str = "improvement";
const LOOP_PREFIX: &str = "loop";

#[derive(Clone)]
pub(crate) struct Source {
    root: PathBuf,
    worktree: String,
    directory: String,
    tree: String,
}

impl Source {
    pub(crate) fn capture(
        storage: &Storage,
        worktree: &str,
        directory: &str,
    ) -> Result<Self, ScratchRefusal> {
        let root = crate::tree_capture::root_for(storage).ok_or(ScratchRefusal::Unreadable)?;
        let tree = crate::tree_capture::capture(&root, worktree, directory)
            .ok_or(ScratchRefusal::Unreadable)?;
        Ok(Self {
            root,
            worktree: worktree.to_string(),
            directory: directory.to_string(),
            tree,
        })
    }

    pub(crate) async fn captured(
        storage: &Storage,
        worktree: &str,
        directory: &str,
    ) -> Result<Self, ScratchRefusal> {
        let (storage, worktree, directory) =
            (storage.clone(), worktree.to_string(), directory.to_string());
        off_the_runtime(move || Self::capture(&storage, &worktree, &directory)).await
    }
}

async fn off_the_runtime<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ScratchRefusal> + Send + 'static,
) -> Result<T, ScratchRefusal> {
    crate::blocking::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| Err(ScratchRefusal::Failed(error.to_string())))
}

pub(crate) const LEFTOVER_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

fn started(folder: &std::path::Path) -> Option<std::time::SystemTime> {
    let files: Vec<std::time::SystemTime> = std::fs::read_dir(folder)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| entry.metadata().ok()?.modified().ok())
        .collect();
    match files.into_iter().max() {
        Some(newest) => Some(newest),
        None => std::fs::metadata(folder).ok()?.modified().ok(),
    }
}

pub(crate) fn sweep_older_than(base: &std::path::Path, age: std::time::Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(base) else {
        return 0;
    };
    let now = crate::clock::now_ms();
    let age_ms = u64::try_from(age.as_millis()).unwrap_or(u64::MAX);
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .filter(|folder| {
            started(folder)
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|since| u64::try_from(since.as_millis()).ok())
                .is_some_and(|started_ms| now.saturating_sub(started_ms) > age_ms)
        })
        .filter(|folder| ellmgate_safe_remove::remove_dir_all_checked(folder).is_ok())
        .count()
}

pub(crate) fn sweep_leftovers() -> usize {
    sweep_older_than(&loop_base(), LEFTOVER_AGE)
}

pub(crate) struct LoopFolder {
    folder: ScratchDir,
}

pub(crate) struct ScratchCopy {
    pub path: PathBuf,
    pub base: Materialised,
}

impl ScratchCopy {
    pub(crate) fn place(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }

    pub(crate) async fn read_changes(&self) -> Result<Vec<ScratchChange>, ScratchRefusal> {
        let (path, base) = (self.path.clone(), self.base.clone());
        off_the_runtime(move || crate::tree_capture::scratch_changes(&path, &base)).await
    }
}

#[cfg(not(test))]
pub(crate) fn loop_base() -> PathBuf {
    crate::storage::data_dir()
        .join(WORKTREE_DIR)
        .join(IMPROVEMENT_DIR)
}

#[cfg(test)]
pub(crate) fn loop_base() -> PathBuf {
    std::env::temp_dir()
        .join(format!("ellmgate-{WORKTREE_DIR}"))
        .join(IMPROVEMENT_DIR)
}

fn prefix(loop_id: &str) -> String {
    let safe: String = loop_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(24)
        .collect();
    format!("{LOOP_PREFIX}-{safe}")
}

impl LoopFolder {
    pub(crate) fn create(loop_id: &str) -> Result<Self, ScratchRefusal> {
        let base = loop_base();
        std::fs::create_dir_all(&base)
            .map_err(|error| ScratchRefusal::Failed(error.to_string()))?;
        ScratchDir::new_in(&base, &prefix(loop_id))
            .map(|folder| Self { folder })
            .map_err(|error| ScratchRefusal::Failed(error.to_string()))
    }

    pub(crate) async fn copied(
        &self,
        index: u8,
        source: &Source,
    ) -> Result<ScratchCopy, ScratchRefusal> {
        let path = dunce::simplified(&self.folder.path().join(index.to_string())).to_path_buf();
        let source = source.clone();
        off_the_runtime(move || copied(path, &source)).await
    }

    pub(crate) async fn removed(self) -> bool {
        crate::blocking::spawn_blocking(move || self.remove())
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(%error, "an improvement scratch folder removal did not finish");
                false
            })
    }

    pub(crate) fn remove(self) -> bool {
        match self.folder.remove() {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(%error, "an improvement scratch folder could not be removed");
                false
            }
        }
    }
}

fn copied(path: PathBuf, source: &Source) -> Result<ScratchCopy, ScratchRefusal> {
    let base = crate::tree_capture::materialise_into(
        &source.root,
        &source.worktree,
        &source.directory,
        &source.tree,
        &path,
    )?;
    Ok(ScratchCopy { path, base })
}

#[cfg(test)]
#[path = "scratch_tests.rs"]
mod tests;
