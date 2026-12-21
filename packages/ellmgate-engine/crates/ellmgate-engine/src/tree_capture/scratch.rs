use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub(super) use super::scratch_guard::safe_relative;
use super::scratch_guard::{grown_past, keep_config, reset_repository};
use super::store::ShadowStore;
use super::tree_diff::{self, Change, Entry};

pub const MAX_SCRATCH_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_SCRATCH_FILES: u64 = 200_000;
pub const MAX_APPLIED_FILE_BYTES: u64 = 1024 * 1024;
const GIT_DIR: &str = ".git";
const BASE_MESSAGE: &str = "base";
const IDENTITY: [(&str, &str); 4] = [
    ("user.name", "Ellmgate"),
    ("user.email", "improvement@ellmgate.invalid"),
    ("commit.gpgsign", "false"),
    ("core.autocrlf", "false"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Materialised {
    pub tree: String,
    pub extent: Extent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Growth {
    pub files: u64,
    pub bytes: u64,
}

pub const GROWTH: Growth = Growth {
    files: 20_000,
    bytes: 256 * 1024 * 1024,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Extent {
    pub files: u64,
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScratchRefusal {
    TooLarge,
    TooManyFiles,
    Unreadable,
    CredentialFolder,
    Failed(String),
}

impl ScratchRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge => "scratch_too_large",
            Self::TooManyFiles => "scratch_too_many_files",
            Self::Unreadable => "scratch_unreadable",
            Self::CredentialFolder => "scratch_credential_folder",
            Self::Failed(_) => "scratch_failed",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScratchChange {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub binary: bool,
    pub oversized: bool,
    pub special: bool,
    pub unsafe_path: bool,
}

impl ScratchChange {
    pub fn appliable(&self) -> bool {
        !self.binary && !self.oversized && !self.special && !self.unsafe_path
    }
}

#[cfg(test)]
pub(super) fn extent_of(listing: &[u8]) -> Extent {
    super::scratch_guard::listing_of(listing).extent
}

pub(super) fn refusal_for(extent: Extent) -> Option<ScratchRefusal> {
    if extent.files > MAX_SCRATCH_FILES {
        Some(ScratchRefusal::TooManyFiles)
    } else if extent.bytes > MAX_SCRATCH_BYTES {
        Some(ScratchRefusal::TooLarge)
    } else {
        None
    }
}

fn init_standalone(destination: &Path) -> Result<(), ScratchRefusal> {
    let output = crate::tools::trusted_program::git_command()
        .and_then(|mut git| {
            git.args(["-c", "init.defaultBranch=main", "init", "--quiet"])
                .arg(destination)
                .current_dir(destination)
                .stdin(Stdio::null())
                .output()
        })
        .map_err(|error| ScratchRefusal::Failed(error.to_string()))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(ScratchRefusal::Failed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ))
    }
}

fn own_repository(destination: &Path) -> ShadowStore {
    ShadowStore::new(destination.join(GIT_DIR), destination.to_path_buf())
}

fn failed(reason: String) -> ScratchRefusal {
    ScratchRefusal::Failed(reason)
}

fn hooks_path(destination: &Path) -> String {
    destination
        .join(GIT_DIR)
        .join("hooks")
        .to_string_lossy()
        .replace('\\', "/")
}

fn tree_of(store: &ShadowStore) -> Result<String, ScratchRefusal> {
    store
        .run(&["add", "--all", "--ignore-errors", "--", "."])
        .map_err(failed)?;
    let tree = store.run(&["write-tree"]).map_err(failed)?;
    Ok(String::from_utf8_lossy(&tree).trim().to_string())
}

pub(super) fn base_commit(destination: &Path) -> Result<String, ScratchRefusal> {
    init_standalone(destination)?;
    let store = own_repository(destination);
    if !store.ready() {
        return Err(failed(String::from("the scratch repository is not ready")));
    }
    for (key, value) in IDENTITY {
        store.run(&["config", key, value]).map_err(failed)?;
    }
    store
        .run(&["config", "core.hooksPath", &hooks_path(destination)])
        .map_err(failed)?;
    let tree = tree_of(&store)?;
    let commit = store
        .run(&["commit-tree", &tree, "-m", BASE_MESSAGE])
        .map_err(failed)?;
    let commit = String::from_utf8_lossy(&commit).trim().to_string();
    store
        .run(&["update-ref", "HEAD", &commit])
        .map_err(failed)?;
    keep_config(destination)?;
    Ok(tree)
}

fn sizes(store: &ShadowStore, objects: &[&str]) -> HashMap<String, u64> {
    let request: String = objects.iter().map(|object| format!("{object}\n")).collect();
    store
        .run_fed(&["cat-file", "--batch-check"], request.as_bytes())
        .map(|raw| {
            String::from_utf8_lossy(&raw)
                .lines()
                .filter_map(|line| {
                    let columns: Vec<&str> = line.split(' ').collect();
                    match columns.as_slice() {
                        [object, _, size] => Some((object.to_string(), size.parse().ok()?)),
                        _ => None,
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

fn contents(store: &ShadowStore, objects: &[&str]) -> HashMap<String, Vec<u8>> {
    if objects.is_empty() {
        return HashMap::new();
    }
    let request: String = objects.iter().map(|object| format!("{object}\n")).collect();
    store
        .run_fed(&["cat-file", "--batch"], request.as_bytes())
        .map(|raw| tree_diff::parse_batch(&raw))
        .unwrap_or_default()
}

fn sides(entry: &Entry) -> Vec<&str> {
    [entry.before.as_deref(), entry.after.as_deref()]
        .into_iter()
        .flatten()
        .collect()
}

fn text_of(blobs: &HashMap<String, Vec<u8>>, object: Option<&String>) -> Option<Option<String>> {
    match object {
        None => Some(None),
        Some(object) => {
            let bytes = blobs.get(object)?;
            (!tree_diff::looks_binary(bytes))
                .then(|| Some(String::from_utf8_lossy(bytes).into_owned()))
        }
    }
}

fn change_of(
    entry: &Entry,
    sized: &HashMap<String, u64>,
    blobs: &HashMap<String, Vec<u8>>,
) -> ScratchChange {
    let oversized = sides(entry)
        .iter()
        .any(|object| sized.get(*object).copied().unwrap_or(u64::MAX) > MAX_APPLIED_FILE_BYTES);
    let texts = (!oversized)
        .then(|| text_of(blobs, entry.before.as_ref()).zip(text_of(blobs, entry.after.as_ref())))
        .flatten();
    let binary = !oversized && texts.is_none();
    let (before, after) = texts.unwrap_or((None, None));
    ScratchChange {
        path: entry.path.clone(),
        before: if entry.change == Change::Added {
            None
        } else {
            before
        },
        after: if entry.change == Change::Deleted {
            None
        } else {
            after
        },
        binary,
        oversized,
        special: entry.special,
        unsafe_path: !safe_relative(&entry.path),
    }
}

pub(super) fn changes_within(
    destination: &Path,
    base: &Materialised,
    growth: Growth,
) -> Result<Vec<ScratchChange>, ScratchRefusal> {
    reset_repository(destination)?;
    if grown_past(destination, base.extent, growth) {
        return Err(ScratchRefusal::TooLarge);
    }
    changes(destination)
}

fn changes(destination: &Path) -> Result<Vec<ScratchChange>, ScratchRefusal> {
    let store = own_repository(destination);
    let now = tree_of(&store)?;
    let base = store.run(&["rev-parse", "HEAD^{tree}"]).map_err(failed)?;
    let base = String::from_utf8_lossy(&base).trim().to_string();
    let raw = store
        .run(&[
            "diff-tree",
            "-r",
            "-z",
            "--raw",
            "--no-renames",
            &base,
            &now,
        ])
        .map_err(failed)?;
    let entries = tree_diff::parse_raw(&raw);
    let objects: Vec<&str> = entries.iter().flat_map(sides).collect();
    let sized = sizes(&store, &objects);
    let small: Vec<&str> = objects
        .iter()
        .copied()
        .filter(|object| {
            sized
                .get(*object)
                .is_some_and(|size| *size <= MAX_APPLIED_FILE_BYTES)
        })
        .collect();
    let blobs = contents(&store, &small);
    Ok(entries
        .iter()
        .map(|entry| change_of(entry, &sized, &blobs))
        .collect())
}

#[cfg(test)]
pub(super) fn standalone(destination: &Path) -> bool {
    let git = destination.join(GIT_DIR);
    git.is_dir()
        && !git.join("objects").join("info").join("alternates").exists()
        && !git.join("commondir").exists()
}

pub(super) fn destination_ok(destination: &Path) -> Result<PathBuf, ScratchRefusal> {
    std::fs::create_dir_all(destination).map_err(|error| failed(error.to_string()))?;
    let empty = std::fs::read_dir(destination)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false);
    if !empty {
        return Err(failed(String::from("the scratch folder is not empty")));
    }
    Ok(destination.to_path_buf())
}

#[cfg(test)]
#[path = "scratch_tests.rs"]
mod tests;
