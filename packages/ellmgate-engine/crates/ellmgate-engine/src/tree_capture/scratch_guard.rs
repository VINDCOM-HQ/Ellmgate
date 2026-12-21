use std::path::{Path, PathBuf};

use ignore::gitignore::{Gitignore, GitignoreBuilder};

use super::scratch::{Extent, Growth, ScratchRefusal};

const GIT_DIR: &str = ".git";
const CONFIG_SIDECAR: &str = "gitconfig";
const GCLOUD_TREE: &str = ".config/gcloud";

pub(crate) fn safe_relative(path: &str) -> bool {
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 2 && bytes[1] == b':';
    !path.is_empty()
        && !path.chars().any(char::is_control)
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains(':')
        && !drive
        && path.split('/').all(|component| {
            !component.is_empty()
                && component != "."
                && component != ".."
                && !component.eq_ignore_ascii_case(GIT_DIR)
        })
}

pub(super) struct Listing {
    pub extent: Extent,
    pub names: Vec<String>,
}

pub(super) fn listing_of(raw: &[u8]) -> Listing {
    let text = String::from_utf8_lossy(raw);
    let mut extent = Extent::default();
    let mut names = Vec::new();
    for record in text.split('\0').filter(|record| !record.is_empty()) {
        let Some((meta, name)) = record.split_once('\t') else {
            continue;
        };
        extent.files += 1;
        extent.bytes += meta
            .split_whitespace()
            .nth(3)
            .and_then(|size| size.parse::<u64>().ok())
            .unwrap_or(0);
        names.push(name.to_string());
    }
    Listing { extent, names }
}

fn credential_component(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let wrapped = format!("/{lower}");
    crate::protected_locations::HOME_CREDENTIAL_TREES
        .iter()
        .filter(|tree| **tree != GCLOUD_TREE)
        .any(|tree| lower.split('/').any(|component| component == *tree))
        || wrapped.contains(&format!("/{GCLOUD_TREE}/"))
}

fn folders_of(names: &[String]) -> std::collections::BTreeSet<String> {
    let mut folders = std::collections::BTreeSet::from([String::new()]);
    for name in names {
        let mut parts: Vec<&str> = name.split('/').collect();
        parts.pop();
        while !parts.is_empty() {
            folders.insert(parts.join("/"));
            parts.pop();
        }
    }
    folders
}

pub(super) fn holds_credential_folder(worktree: &Path, names: &[String]) -> bool {
    names.iter().any(|name| credential_component(name))
        || folders_of(names).iter().any(|folder| {
            crate::protected_locations::HOME_CREDENTIAL_TREES
                .iter()
                .any(|tree| worktree.join(folder).join(tree).is_dir())
        })
}

fn exclusion_patterns() -> Vec<String> {
    let relative_protected = crate::shell_parser::DEFAULT_PROTECTED_PATHS
        .iter()
        .filter(|pattern| !pattern.starts_with('/'));
    super::store::exclusion_lines()
        .chain(crate::shell_parser::DEFAULT_SECRET_FILES.iter().copied())
        .chain(relative_protected.copied())
        .chain(
            crate::protected_locations::HOME_CREDENTIAL_FILES
                .iter()
                .copied(),
        )
        .map(str::to_string)
        .collect()
}

fn matcher() -> Option<Gitignore> {
    let mut builder = GitignoreBuilder::new("");
    for pattern in exclusion_patterns() {
        builder.add_line(None, &pattern).ok()?;
    }
    builder.build().ok()
}

pub(super) fn kept_names(names: &[String]) -> Option<Vec<String>> {
    let matcher = matcher()?;
    Some(
        names
            .iter()
            .filter(|name| safe_relative(name))
            .filter(|name| {
                !matcher
                    .matched_path_or_any_parents(Path::new(name.as_str()), false)
                    .is_ignore()
            })
            .cloned()
            .collect(),
    )
}

pub(super) fn sidecar(destination: &Path) -> PathBuf {
    let name = destination
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    destination.with_file_name(format!("{name}.{CONFIG_SIDECAR}"))
}

pub(super) fn keep_config(destination: &Path) -> Result<(), ScratchRefusal> {
    let config = std::fs::read(destination.join(GIT_DIR).join("config"))
        .map_err(|error| ScratchRefusal::Failed(error.to_string()))?;
    std::fs::write(sidecar(destination), config)
        .map_err(|error| ScratchRefusal::Failed(error.to_string()))
}

pub(super) fn reset_repository(destination: &Path) -> Result<(), ScratchRefusal> {
    let git = destination.join(GIT_DIR);
    let metadata = std::fs::symlink_metadata(&git).map_err(|_| ScratchRefusal::Unreadable)?;
    let linked = git.join("objects").join("info").join("alternates").exists()
        || git.join("commondir").exists();
    if !metadata.is_dir() || metadata.file_type().is_symlink() || linked {
        return Err(ScratchRefusal::Unreadable);
    }
    let config = std::fs::read(sidecar(destination)).map_err(|_| ScratchRefusal::Unreadable)?;
    std::fs::write(git.join("config"), config)
        .map_err(|error| ScratchRefusal::Failed(error.to_string()))?;
    match std::fs::remove_file(git.join("info").join("attributes")) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(ScratchRefusal::Failed(error.to_string())),
    }
}

pub(super) fn grown_past(destination: &Path, base: Extent, growth: Growth) -> bool {
    let mut files: u64 = 0;
    let mut bytes: u64 = 0;
    let walker = walkdir::WalkDir::new(destination)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| entry.depth() != 1 || entry.file_name() != GIT_DIR);
    for entry in walker {
        let Ok(entry) = entry else {
            return true;
        };
        if entry.file_type().is_dir() {
            continue;
        }
        files += 1;
        bytes += entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        if files > base.files.saturating_add(growth.files)
            || bytes > base.bytes.saturating_add(growth.bytes)
        {
            return true;
        }
    }
    false
}
