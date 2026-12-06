use std::path::{Component, Path, PathBuf};

use crate::refusal::{Refusal, RemovalRefused};

pub(crate) enum Entry {
    Missing,
    Directory,
}

fn refuse<T>(path: &Path, reason: Refusal) -> Result<T, RemovalRefused> {
    Err(RemovalRefused::new(path, reason))
}

pub(crate) fn require_absolute_shape(path: &Path) -> Result<(), RemovalRefused> {
    let text = path.as_os_str();
    if text.is_empty() {
        return refuse(path, Refusal::EmptyPath);
    }
    if text.as_encoded_bytes().contains(&0) {
        return refuse(path, Refusal::NullByte);
    }
    if !path.is_absolute() {
        return refuse(path, Refusal::RelativePath);
    }
    let has_parent_segment = text
        .to_string_lossy()
        .split(['/', '\\'])
        .any(|segment| segment == "..");
    if has_parent_segment
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return refuse(path, Refusal::ParentComponent);
    }
    Ok(())
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &std::fs::Metadata) -> bool {
    false
}

pub(crate) fn inspect_directory(path: &Path) -> Result<Entry, RemovalRefused> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Entry::Missing),
        Err(_) => refuse(path, Refusal::Unresolvable),
        Ok(metadata) if metadata.file_type().is_symlink() || is_reparse_point(&metadata) => {
            refuse(path, Refusal::SymbolicLink)
        }
        Ok(metadata) if !metadata.is_dir() => refuse(path, Refusal::NotADirectory),
        Ok(_) => Ok(Entry::Directory),
    }
}

pub(crate) fn canonical(path: &Path) -> Result<PathBuf, RemovalRefused> {
    std::fs::canonicalize(path).or_else(|_| refuse(path, Refusal::Unresolvable))
}

pub(crate) fn require_not_root(canonical: &Path, original: &Path) -> Result<(), RemovalRefused> {
    match canonical.parent() {
        Some(_) => Ok(()),
        None => refuse(original, Refusal::FilesystemRoot),
    }
}

pub(crate) fn canonical_base(base: &Path) -> Result<PathBuf, RemovalRefused> {
    require_absolute_shape(base)?;
    let resolved = canonical(base)?;
    require_not_root(&resolved, base)?;
    Ok(resolved)
}

pub(crate) fn canonical_temp_root() -> Option<PathBuf> {
    std::fs::canonicalize(std::env::temp_dir()).ok()
}

fn home_dirs() -> Vec<PathBuf> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .collect()
}

fn resolve_leniently(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    path.ancestors().find_map(|ancestor| {
        let resolved = std::fs::canonicalize(ancestor).ok()?;
        let remainder = path.strip_prefix(ancestor).ok()?;
        Some(resolved.join(remainder))
    })
}

fn protected_paths(original: &Path) -> Result<Vec<(PathBuf, Refusal)>, RemovalRefused> {
    let working = std::env::current_dir().or_else(|_| refuse(original, Refusal::Unresolvable))?;
    let manifest = std::env::var_os("CARGO_MANIFEST_DIR")
        .filter(|value| !value.is_empty())
        .map(|value| (PathBuf::from(value), Refusal::ContainsManifestDirectory));
    let homes = home_dirs()
        .into_iter()
        .map(|home| (home, Refusal::ContainsHomeDirectory));
    Ok(
        std::iter::once((working, Refusal::ContainsWorkingDirectory))
            .chain(manifest)
            .chain(homes)
            .filter_map(|(path, reason)| {
                resolve_leniently(&path).map(|resolved| (resolved, reason))
            })
            .collect(),
    )
}

pub(crate) fn require_unprotected(canonical: &Path, original: &Path) -> Result<(), RemovalRefused> {
    match protected_paths(original)?
        .into_iter()
        .find(|(protected, _)| protected.starts_with(canonical))
    {
        Some((_, reason)) => refuse(original, reason),
        None => Ok(()),
    }
}
