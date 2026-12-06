use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::checks::{
    Entry, canonical, canonical_base, inspect_directory, require_absolute_shape,
    require_unprotected,
};
use crate::refusal::{Refusal, RemovalRefused};
use crate::token::new_token;

pub const SCRATCH_MARKER_FILE: &str = ".ellmgate-test-scratch";
const MIN_TOKEN_LENGTH: usize = 32;
const MAX_PREFIX_LENGTH: usize = 64;
const NAME_SUFFIX_LENGTH: usize = 16;
const CREATE_ATTEMPTS: usize = 16;

#[derive(Debug)]
pub struct ScratchDir {
    path: PathBuf,
    root: PathBuf,
    token: String,
    removed: bool,
}

fn valid_prefix(prefix: &str) -> bool {
    let mut characters = prefix.chars();
    let Some(first) = characters.next() else {
        return false;
    };
    prefix.len() <= MAX_PREFIX_LENGTH
        && first.is_ascii_alphanumeric()
        && characters.all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
}

#[cfg(unix)]
fn create_private_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().mode(0o700).create(path)
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> io::Result<()> {
    std::fs::DirBuilder::new().create(path)
}

fn create_unique_dir(root: &Path, prefix: &str) -> io::Result<PathBuf> {
    for _ in 0..CREATE_ATTEMPTS {
        let suffix: String = new_token().chars().take(NAME_SUFFIX_LENGTH).collect();
        let path = root.join(format!("{prefix}-{suffix}"));
        match create_private_dir(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a unique scratch directory",
    ))
}

fn write_marker(path: &Path, token: &str) -> io::Result<()> {
    let mut marker = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path.join(SCRATCH_MARKER_FILE))?;
    marker.write_all(token.as_bytes())?;
    marker.sync_all()
}

impl ScratchDir {
    pub fn new(prefix: &str) -> io::Result<Self> {
        Self::new_in(&std::env::temp_dir(), prefix)
    }

    pub fn new_in(base: &Path, prefix: &str) -> io::Result<Self> {
        if !valid_prefix(prefix) {
            return Err(RemovalRefused::new(Path::new(prefix), Refusal::InvalidPrefix).into());
        }
        let root = canonical_base(base)?;
        let path = create_unique_dir(&root, prefix)?;
        let token = new_token();
        if let Err(error) = write_marker(&path, &token) {
            let _ = std::fs::remove_dir(&path);
            return Err(error);
        }
        Ok(Self {
            path,
            root,
            token,
            removed: false,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn remove(mut self) -> io::Result<()> {
        self.removed = true;
        remove_scratch_dir_in(&self.root, &self.path, &self.token)
    }
}

impl AsRef<Path> for ScratchDir {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

impl std::ops::Deref for ScratchDir {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.path
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        if !self.removed {
            let _ = remove_scratch_dir_in(&self.root, &self.path, &self.token);
        }
    }
}

fn require_marker(canonical: &Path, original: &Path, token: &str) -> Result<(), RemovalRefused> {
    let marker = canonical.join(SCRATCH_MARKER_FILE);
    let is_plain_file = std::fs::symlink_metadata(&marker)
        .map(|metadata| metadata.file_type().is_file())
        .unwrap_or(false);
    if !is_plain_file {
        return Err(RemovalRefused::new(original, Refusal::MarkerMissing));
    }
    match std::fs::read_to_string(&marker) {
        Ok(contents) if contents == token => Ok(()),
        _ => Err(RemovalRefused::new(original, Refusal::MarkerMismatch)),
    }
}

fn removable_scratch_path(
    base: &Path,
    path: &Path,
    token: &str,
) -> Result<Option<PathBuf>, RemovalRefused> {
    require_absolute_shape(path)?;
    if token.len() < MIN_TOKEN_LENGTH {
        return Err(RemovalRefused::new(path, Refusal::MissingToken));
    }
    if let Entry::Missing = inspect_directory(path)? {
        return Ok(None);
    }
    let resolved = canonical(path)?;
    let root = canonical_base(base)?;
    if resolved == root {
        return Err(RemovalRefused::new(path, Refusal::ScratchRootItself));
    }
    if resolved.parent() != Some(root.as_path()) {
        return Err(RemovalRefused::new(
            path,
            Refusal::NotDirectChildOfScratchRoot,
        ));
    }
    require_unprotected(&resolved, path)?;
    require_marker(&resolved, path, token)?;
    Ok(Some(resolved))
}

pub fn remove_scratch_dir(path: &Path, token: &str) -> io::Result<()> {
    remove_scratch_dir_in(&std::env::temp_dir(), path, token)
}

pub fn remove_scratch_dir_in(base: &Path, path: &Path, token: &str) -> io::Result<()> {
    match removable_scratch_path(base, path, token)? {
        Some(target) => std::fs::remove_dir_all(target),
        None => Ok(()),
    }
}

#[cfg(test)]
#[path = "scratch_tests.rs"]
mod tests;
