use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use super::installed::installed_program_folder;
use super::{Category, SandboxEntry, paths};

const ROOT_BUDGET: usize = 2048;
const DEPTH: usize = 8;
const MAX_FOLDERS: usize = 512;
const SWEEP_EVERY: Duration = Duration::from_secs(2);

type Key = (u64, u64, u64);
type Stamps = Vec<(PathBuf, Option<SystemTime>)>;

struct Root {
    swept: Instant,
    folders: Stamps,
    ids: HashMap<Key, Category>,
    complete: bool,
}

static ROOTS: OnceLock<Mutex<HashMap<String, Root>>> = OnceLock::new();

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    Clear,
    Protected(Category),
    Uncertain,
}

struct Walk {
    category: Category,
    budget: usize,
    ids: HashMap<Key, Category>,
    folders: Stamps,
}

fn stamp(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
}

fn collect(path: &Path, depth: usize, walk: &mut Walk) {
    if walk.budget == 0 {
        return;
    }
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return;
    };
    if metadata.is_file() {
        walk.budget -= 1;
        if let Some(identity) = paths::file_identity(path) {
            walk.ids.insert(identity.key(), walk.category);
        }
        return;
    }
    if !metadata.is_dir() || depth == 0 {
        return;
    }
    if walk.folders.len() < MAX_FOLDERS {
        walk.folders.push((path.to_path_buf(), stamp(path)));
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        collect(&entry.path(), depth - 1, walk);
    }
}

fn gathered(root: &str, category: Category) -> Root {
    let mut walk = Walk {
        category,
        budget: ROOT_BUDGET,
        ids: HashMap::new(),
        folders: Vec::new(),
    };
    collect(Path::new(root), DEPTH, &mut walk);
    let complete = walk.budget > 0 && walk.folders.len() < MAX_FOLDERS;
    if walk.folders.is_empty() {
        walk.folders
            .push((PathBuf::from(root), stamp(Path::new(root))));
    }
    Root {
        swept: Instant::now(),
        folders: walk.folders,
        ids: walk.ids,
        complete,
    }
}

fn stale(entry: &mut Root) -> bool {
    let Some((top, seen)) = entry.folders.first() else {
        return true;
    };
    if stamp(top) != *seen {
        return true;
    }
    if entry.swept.elapsed() < SWEEP_EVERY {
        return false;
    }
    entry.swept = Instant::now();
    entry
        .folders
        .iter()
        .skip(1)
        .any(|(folder, seen)| stamp(folder) != *seen)
}

fn lookup(root: &str, category: Category, key: Key) -> (Option<Category>, bool) {
    let mut roots = ROOTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if roots.get_mut(root).is_none_or(stale) {
        roots.insert(root.to_string(), gathered(root, category));
    }
    roots.get(root).map_or((None, false), |entry| {
        (entry.ids.get(&key).copied(), entry.complete)
    })
}

pub(crate) fn verdict(roots: &[(String, Category)], target: &Path) -> Verdict {
    let Ok(metadata) = std::fs::symlink_metadata(target) else {
        return Verdict::Clear;
    };
    if !metadata.is_file() {
        return Verdict::Clear;
    }
    let Some(identity) = paths::file_identity(target) else {
        return Verdict::Uncertain;
    };
    let mut complete = true;
    for (root, category) in roots {
        let (found, whole) = lookup(root, *category, identity.key());
        if let Some(category) = found {
            return Verdict::Protected(category);
        }
        complete &= whole;
    }
    if identity.links > 1 && !complete {
        return Verdict::Uncertain;
    }
    Verdict::Clear
}

const IDENTITY_SKIPPED: [&str; 4] = ["logs", "cache", "tmp", "machine-logs"];

pub(super) fn identity_roots(sandbox: &[(SandboxEntry, Category)]) -> Vec<(String, Category)> {
    let installed =
        installed_program_folder().map(|path| path.to_string_lossy().replace('\\', "/"));
    let mut roots: Vec<(String, Category)> = sandbox
        .iter()
        .filter(|(_, category)| *category != Category::System)
        .filter(|(entry, _)| {
            let last = entry
                .path
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            !IDENTITY_SKIPPED.contains(&last.as_str())
                && installed.as_deref() != Some(entry.path.as_str())
        })
        .map(|(entry, category)| (entry.path.clone(), *category))
        .collect();
    roots.sort_by_key(|(_, category)| *category != Category::Credentials);
    roots
}
