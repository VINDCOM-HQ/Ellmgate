use std::collections::{BTreeSet, HashSet};
use std::path::{Component, Path, PathBuf};

use serde_json::Value;

#[path = "tree_capture/scratch.rs"]
mod scratch;
#[path = "tree_capture/scratch_guard.rs"]
mod scratch_guard;
#[path = "tree_capture/store.rs"]
mod store;
#[path = "tree_capture/tree_diff.rs"]
mod tree_diff;

#[cfg(test)]
pub use scratch::Growth;
pub use scratch::{GROWTH, Materialised, ScratchChange, ScratchRefusal};
pub(crate) use scratch_guard::safe_relative;
use store::ShadowStore;

pub struct ChangedFiles {
    pub hash: String,
    pub files: Vec<String>,
}

pub struct UndoOutcome {
    pub ok: bool,
    pub failed: Vec<(String, String)>,
}

const WHOLE_TREE: &str = ".";
const OUTSIDE_PROJECT: &str = "the file is outside the project folder";
const UNKNOWN_SNAPSHOT: &str = "the snapshot reference is not a git object name";
const MISSING_SNAPSHOT: &str = "the snapshot is no longer in the store";
const LOCK_UNAVAILABLE: &str = "the snapshot store is in use";

struct FileToRestore {
    absolute: String,
    relative: String,
}

struct RestoreBatch {
    tree: String,
    files: Vec<FileToRestore>,
}

fn is_object_name(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn forward_slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

const REPOSITORY_SUFFIX: &str = ".git";
const PRUNE_GRACE: &str = "--expire=1.hour.ago";
const KEEP_REFS: &str = "refs/ellmgate/keep/";

pub fn root_for(storage: &crate::storage::Storage) -> Option<PathBuf> {
    storage.tree_capture_root().ok()
}

fn store_location(root: &Path, project_id: &str) -> PathBuf {
    root.join(format!("{project_id}{REPOSITORY_SUFFIX}"))
}

pub fn store_key(root: &Path, directory: &str) -> PathBuf {
    store_location(root, &crate::project::resolve_project_id(directory))
}

fn scope_pathspec(worktree: &Path, directory: &str) -> String {
    pathdiff::diff_paths(directory, worktree)
        .map(|relative| forward_slashes(&relative))
        .filter(|relative| {
            !relative.is_empty()
                && !relative.starts_with("..")
                && !Path::new(relative).is_absolute()
        })
        .unwrap_or_else(|| String::from(WHOLE_TREE))
}

fn snapshots_enabled(directory: &str) -> bool {
    match crate::config::merged_config(directory).get("snapshot") {
        Some(Value::Bool(enabled)) => *enabled,
        Some(Value::Object(settings)) => settings
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        _ => true,
    }
}

struct Workspace {
    store: ShadowStore,
    pathspec: String,
}

impl Workspace {
    fn open(root: &Path, worktree: &str, directory: &str) -> Self {
        let tree = PathBuf::from(worktree);
        let location = store_location(root, &crate::project::resolve_project_id(directory));
        Self {
            pathspec: scope_pathspec(&tree, directory),
            store: ShadowStore::new(location, tree),
        }
    }

    #[cfg(test)]
    fn at(store: PathBuf, worktree: PathBuf, pathspec: &str) -> Self {
        Self {
            store: ShadowStore::new(store, worktree),
            pathspec: pathspec.to_string(),
        }
    }

    fn absolute(&self, relative: &str) -> String {
        forward_slashes(&self.store.worktree().join(relative))
    }

    fn relative(&self, absolute: &str) -> Option<String> {
        pathdiff::diff_paths(
            dunce::simplified(Path::new(absolute)),
            self.store.worktree(),
        )
        .filter(|relative| {
            relative.components().next().is_some()
                && relative
                    .components()
                    .all(|part| matches!(part, Component::Normal(_)))
        })
        .map(|relative| forward_slashes(&relative))
    }

    fn capture_unlocked(&self) -> Option<String> {
        if !self.store.ready() {
            return None;
        }
        if let Err(reason) =
            self.store
                .run(&["add", "--all", "--ignore-errors", "--", &self.pathspec])
        {
            tracing::debug!(%reason, "snapshot staging skipped some files");
        }
        let tree = self.store.run(&["write-tree"]).ok()?;
        let tree = String::from_utf8_lossy(&tree).trim().to_string();
        is_object_name(&tree).then_some(tree)
    }

    fn capture(&self) -> Option<String> {
        let held = self.store.exclusive();
        let _guard = held.guard()?;
        self.capture_unlocked()
    }

    fn changed_since(&self, tree: &str) -> Vec<String> {
        if !is_object_name(tree) {
            return Vec::new();
        }
        let held = self.store.exclusive();
        let Some(_guard) = held.guard() else {
            return Vec::new();
        };
        let Some(current) = self.capture_unlocked() else {
            return Vec::new();
        };
        self.store
            .run(&[
                "diff-tree",
                "-r",
                "-z",
                "--name-only",
                "--no-renames",
                tree,
                &current,
                "--",
                &self.pathspec,
            ])
            .map(|raw| tree_diff::parse_names(&raw))
            .unwrap_or_default()
            .iter()
            .map(|relative| self.absolute(relative))
            .collect()
    }

    fn compare(&self, from: &str, to: &str) -> Vec<Value> {
        if !is_object_name(from) || !is_object_name(to) {
            return Vec::new();
        }
        tree_diff::between(&self.store, from, to, &self.pathspec)
    }

    fn listing(&self, tree: &str) -> Option<scratch_guard::Listing> {
        if !is_object_name(tree) {
            return None;
        }
        let held = self.store.exclusive();
        let _guard = held.guard()?;
        self.store
            .run(&["ls-tree", "-r", "-l", "-z", tree])
            .ok()
            .map(|listing| scratch_guard::listing_of(&listing))
    }

    fn restore_into(&self, tree: &str, names: &[String], destination: &Path) -> Result<(), String> {
        let held = self.store.exclusive();
        let _guard = held.guard().ok_or_else(|| String::from(LOCK_UNAVAILABLE))?;
        let target = ShadowStore::new(
            self.store.location().to_path_buf(),
            destination.to_path_buf(),
        );
        let source = format!("--source={tree}");
        let listing: Vec<u8> = names
            .iter()
            .flat_map(|name| name.bytes().chain(std::iter::once(0)))
            .collect();
        target
            .run_fed(
                &[
                    "restore",
                    &source,
                    "--worktree",
                    "--overlay",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                ],
                &listing,
            )
            .map(drop)
    }

    fn materialise(&self, tree: &str) {
        if !is_object_name(tree) {
            return;
        }
        let held = self.store.exclusive();
        let Some(_guard) = held.guard() else {
            return;
        };
        let source = format!("--source={tree}");
        if let Err(reason) = self.store.run(&[
            "restore",
            &source,
            "--worktree",
            "--overlay",
            "--",
            WHOLE_TREE,
        ]) {
            tracing::warn!(%reason, "snapshot restore did not complete");
        }
    }

    fn batches(
        &self,
        patches: &[ChangedFiles],
        failed: &mut Vec<(String, String)>,
    ) -> Vec<RestoreBatch> {
        let mut seen: HashSet<&str> = HashSet::new();
        let mut batches: Vec<RestoreBatch> = Vec::new();
        for patch in patches {
            for file in &patch.files {
                if !seen.insert(file.as_str()) {
                    continue;
                }
                let Some(relative) = self.relative(file) else {
                    failed.push((file.clone(), String::from(OUTSIDE_PROJECT)));
                    continue;
                };
                let entry = FileToRestore {
                    absolute: file.clone(),
                    relative,
                };
                match batches.iter_mut().find(|batch| batch.tree == patch.hash) {
                    Some(batch) => batch.files.push(entry),
                    None => batches.push(RestoreBatch {
                        tree: patch.hash.clone(),
                        files: vec![entry],
                    }),
                }
            }
        }
        batches
    }

    fn holds_tree(&self, tree: &str) -> bool {
        self.store
            .run(&["cat-file", "-e", &format!("{tree}^{{tree}}")])
            .is_ok()
    }

    fn presence(&self, batch: &RestoreBatch) -> Option<Vec<bool>> {
        let request: String = batch
            .files
            .iter()
            .map(|file| format!("{}:{}\n", batch.tree, file.relative))
            .collect();
        let raw = self
            .store
            .run_fed(&["cat-file", "--batch-check"], request.as_bytes())
            .ok()?;
        let answers: Vec<bool> = String::from_utf8_lossy(&raw)
            .lines()
            .map(|line| !line.ends_with(" missing"))
            .collect();
        (answers.len() == batch.files.len()).then_some(answers)
    }

    fn write_back(&self, tree: &str, files: &[&FileToRestore], failed: &mut Vec<(String, String)>) {
        if files.is_empty() {
            return;
        }
        let source = format!("--source={tree}");
        let listing: Vec<u8> = files
            .iter()
            .flat_map(|file| file.relative.bytes().chain(std::iter::once(0)))
            .collect();
        let together = self.store.run_fed(
            &[
                "restore",
                &source,
                "--worktree",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &listing,
        );
        if together.is_ok() {
            return;
        }
        for file in files {
            if let Err(reason) =
                self.store
                    .run(&["restore", &source, "--worktree", "--", &file.relative])
            {
                failed.push((file.absolute.clone(), reason));
            }
        }
    }

    fn remove_created(files: &[&FileToRestore], failed: &mut Vec<(String, String)>) {
        for file in files {
            match std::fs::remove_file(&file.absolute) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    failed.push((file.absolute.clone(), format!("delete failed: {error}")))
                }
            }
        }
    }

    fn bring_back(&self, patches: &[ChangedFiles]) -> UndoOutcome {
        let held = self.store.exclusive();
        let Some(_guard) = held.guard() else {
            return UndoOutcome {
                ok: false,
                failed: patches
                    .iter()
                    .flat_map(|patch| patch.files.iter())
                    .map(|file| (file.clone(), String::from(LOCK_UNAVAILABLE)))
                    .collect(),
            };
        };
        let mut failed: Vec<(String, String)> = Vec::new();
        for batch in self.batches(patches, &mut failed) {
            let refusal = if !is_object_name(&batch.tree) {
                Some(UNKNOWN_SNAPSHOT)
            } else if !self.holds_tree(&batch.tree) {
                Some(MISSING_SNAPSHOT)
            } else {
                None
            };
            let answers = match refusal {
                Some(_) => None,
                None => self.presence(&batch),
            };
            let Some(answers) = answers else {
                let reason = refusal.unwrap_or(UNKNOWN_SNAPSHOT);
                failed.extend(
                    batch
                        .files
                        .iter()
                        .map(|file| (file.absolute.clone(), String::from(reason))),
                );
                continue;
            };
            let (kept, created): (Vec<_>, Vec<_>) = batch
                .files
                .iter()
                .zip(answers)
                .partition(|(_, present)| *present);
            let kept: Vec<&FileToRestore> = kept.into_iter().map(|(file, _)| file).collect();
            let created: Vec<&FileToRestore> = created.into_iter().map(|(file, _)| file).collect();
            self.write_back(&batch.tree, &kept, &mut failed);
            Self::remove_created(&created, &mut failed);
        }
        UndoOutcome {
            ok: failed.is_empty(),
            failed,
        }
    }
}

pub fn capture(root: &Path, worktree: &str, directory: &str) -> Option<String> {
    if !snapshots_enabled(directory) || crate::project::is_root_or_home(directory) {
        return None;
    }
    Workspace::open(root, worktree, directory).capture()
}

pub fn changes_since(root: &Path, worktree: &str, directory: &str, hash: &str) -> ChangedFiles {
    let files = if crate::project::is_root_or_home(directory) {
        Vec::new()
    } else {
        Workspace::open(root, worktree, directory).changed_since(hash)
    };
    ChangedFiles {
        hash: hash.to_string(),
        files,
    }
}

pub fn restore(root: &Path, worktree: &str, directory: &str, snapshot: &str) {
    Workspace::open(root, worktree, directory).materialise(snapshot);
}

pub fn undo(root: &Path, worktree: &str, directory: &str, patches: &[ChangedFiles]) -> UndoOutcome {
    Workspace::open(root, worktree, directory).bring_back(patches)
}

pub fn diff_between(
    root: &Path,
    worktree: &str,
    directory: &str,
    from: &str,
    to: &str,
) -> Vec<Value> {
    Workspace::open(root, worktree, directory).compare(from, to)
}

pub fn materialise_into(
    root: &Path,
    worktree: &str,
    directory: &str,
    tree: &str,
    destination: &Path,
) -> Result<Materialised, ScratchRefusal> {
    let workspace = Workspace::open(root, worktree, directory);
    let listing = workspace.listing(tree).ok_or(ScratchRefusal::Unreadable)?;
    let extent = listing.extent;
    if let Some(refusal) = scratch::refusal_for(extent) {
        return Err(refusal);
    }
    if scratch_guard::holds_credential_folder(Path::new(worktree), &listing.names) {
        return Err(ScratchRefusal::CredentialFolder);
    }
    let kept = scratch_guard::kept_names(&listing.names).ok_or(ScratchRefusal::Unreadable)?;
    let destination = scratch::destination_ok(destination)?;
    if !kept.is_empty() {
        workspace
            .restore_into(tree, &kept, &destination)
            .map_err(ScratchRefusal::Failed)?;
    }
    let tree = scratch::base_commit(&destination)?;
    Ok(Materialised { tree, extent })
}

pub fn scratch_changes(
    destination: &Path,
    base: &Materialised,
) -> Result<Vec<ScratchChange>, ScratchRefusal> {
    scratch::changes_within(destination, base, GROWTH)
}

#[cfg(test)]
pub fn scratch_changes_within(
    destination: &Path,
    base: &Materialised,
    growth: Growth,
) -> Result<Vec<ScratchChange>, ScratchRefusal> {
    scratch::changes_within(destination, base, growth)
}

#[cfg(test)]
pub fn is_standalone(destination: &Path) -> bool {
    scratch::standalone(destination)
}

fn keep_refs_script(store: &ShadowStore, live: &[String]) -> String {
    let listed = store
        .run(&["for-each-ref", "--format=%(refname)", KEEP_REFS])
        .map(|raw| String::from_utf8_lossy(&raw).into_owned())
        .unwrap_or_default();
    let existing: BTreeSet<&str> = listed
        .lines()
        .filter(|name| name.starts_with(KEEP_REFS))
        .collect();
    let wanted: BTreeSet<&str> = live
        .iter()
        .map(String::as_str)
        .filter(|tree| is_object_name(tree))
        .collect();
    let deletes = existing
        .iter()
        .filter(|name| {
            name.strip_prefix(KEEP_REFS)
                .is_none_or(|tree| !wanted.contains(tree))
        })
        .map(|name| format!("delete {name}\n"));
    let keeps = wanted
        .iter()
        .filter(|tree| !existing.contains(format!("{KEEP_REFS}{tree}").as_str()))
        .map(|tree| format!("update {KEEP_REFS}{tree} {tree}\n"));
    deletes.chain(keeps).collect()
}

pub fn prune(root: &Path, project_id: &str, live: &[String], workspace_empty: bool) {
    prune_with(root, project_id, live, workspace_empty, PRUNE_GRACE);
}

fn prune_with(root: &Path, project_id: &str, live: &[String], workspace_empty: bool, grace: &str) {
    let location = store_location(root, project_id);
    if !location.join("HEAD").is_file() {
        return;
    }
    let store = ShadowStore::new(location, root.to_path_buf());
    let held = store.exclusive();
    let Some(guard) = held.guard() else {
        return;
    };
    if workspace_empty {
        drop(guard);
        if let Err(error) = ellmgate_safe_remove::remove_dir_all_checked(store.location()) {
            tracing::warn!(%error, "the snapshot store could not be removed");
        }
        return;
    }
    let script = keep_refs_script(&store, live);
    if let Err(reason) = store.run_fed(&["update-ref", "--stdin"], script.as_bytes()) {
        tracing::warn!(%reason, "snapshot references could not be refreshed; pruning skipped");
        return;
    }
    if let Err(reason) = store.run(&["prune", grace]) {
        tracing::warn!(%reason, "the snapshot store could not be pruned");
    }
}

#[cfg(test)]
#[path = "tree_capture/tests.rs"]
mod tests;
