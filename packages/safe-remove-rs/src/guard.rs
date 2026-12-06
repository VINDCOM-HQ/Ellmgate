use std::io;
use std::path::{Path, PathBuf};

use crate::checks::{
    Entry, canonical, canonical_temp_root, inspect_directory, require_absolute_shape,
    require_not_root, require_unprotected,
};
use crate::refusal::{Refusal, RemovalRefused};

pub fn check_removal_target(path: &Path) -> Result<PathBuf, RemovalRefused> {
    require_absolute_shape(path)?;
    if let Entry::Missing = inspect_directory(path)? {
        return Ok(path.to_path_buf());
    }
    let resolved = canonical(path)?;
    require_not_root(&resolved, path)?;
    if canonical_temp_root().as_deref() == Some(resolved.as_path()) {
        return Err(RemovalRefused::new(path, Refusal::ScratchRootItself));
    }
    require_unprotected(&resolved, path)?;
    Ok(resolved)
}

pub fn remove_dir_all_checked(path: &Path) -> io::Result<()> {
    let target = check_removal_target(path)?;
    std::fs::remove_dir_all(target)
}

#[cfg(test)]
#[path = "guard_tests.rs"]
mod tests;
