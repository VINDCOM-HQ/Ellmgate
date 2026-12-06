use std::fs::File;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};

const RANDOM_NAME_BYTES: usize = 16;

pub struct ScratchFile {
    pub path: PathBuf,
    pub file: File,
}

pub fn random_name(stem: &str, extension: &str) -> Result<String> {
    valid_part(stem)?;
    valid_part(extension)?;
    let mut random = [0u8; RANDOM_NAME_BYTES];
    getrandom::getrandom(&mut random)
        .map_err(|_| anyhow!("the system random source is unavailable"))?;
    Ok(format!("{stem}-{}.{extension}", hex::encode(random)))
}

fn valid_part(part: &str) -> Result<()> {
    let valid = !part.is_empty()
        && part.len() <= 64
        && part
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'));
    if !valid {
        bail!("a private file name part must be 1 to 64 ASCII letters, digits, '-' or '_'")
    }
    Ok(())
}

pub fn create_in(dir: &Path, stem: &str, extension: &str) -> Result<ScratchFile> {
    let path = dir.join(random_name(stem, extension)?);
    let file = create_new_private(&path)?;
    Ok(ScratchFile { path, file })
}

pub fn create_in_user_tmp(stem: &str, extension: &str) -> Result<ScratchFile> {
    create_in(&crate::layout::user_tmp_dir()?, stem, extension)
}

#[cfg(unix)]
pub fn create_new_private(path: &Path) -> Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .with_context(|| format!("could not create the private file {}", path.display()))?;
    let metadata = file
        .metadata()
        .context("could not inspect a new private file")?;
    if !metadata.is_file() {
        bail!("a new private file is not a regular file")
    }
    Ok(file)
}

#[cfg(target_os = "windows")]
pub fn create_new_private(path: &Path) -> Result<File> {
    crate::windows_acl::create_private_file(path)
        .with_context(|| format!("could not create the private file {}", path.display()))
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn create_new_private(_path: &Path) -> Result<File> {
    bail!("private files are unavailable on this operating system")
}

pub fn create_private_run_dir(parent: &Path, stem: &str) -> Result<PathBuf> {
    valid_part(stem)?;
    crate::layout::ensure_private_dir(parent)?;
    let dir = parent.join(crate::user_runtime::random_folder_name(&format!(
        "{stem}-"
    ))?);
    create_new_private_dir(&dir)?;
    Ok(dir)
}

#[cfg(unix)]
fn create_new_private_dir(dir: &Path) -> Result<()> {
    use std::os::unix::fs::DirBuilderExt;

    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(dir)
        .with_context(|| format!("could not create the private folder {}", dir.display()))?;
    if crate::user_runtime::private_folder(dir).is_none() {
        let _ = std::fs::remove_dir(dir);
        bail!(
            "the folder {} is not private to this account",
            dir.display()
        )
    }
    Ok(())
}

#[cfg(not(unix))]
fn create_new_private_dir(dir: &Path) -> Result<()> {
    std::fs::create_dir(dir)
        .with_context(|| format!("could not create the private folder {}", dir.display()))?;
    crate::layout::ensure_private_dir(dir)
}

#[cfg(test)]
#[path = "scratch_file_tests.rs"]
mod tests;
