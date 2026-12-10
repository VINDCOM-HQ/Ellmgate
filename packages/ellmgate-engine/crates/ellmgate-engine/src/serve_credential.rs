use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow};
use base64::Engine;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub(crate) const FILE_NAME: &str = "serve-credential.json";
pub(crate) const USERNAME: &str = "ellmgate";
const PASSWORD_BYTES: usize = 32;

pub(crate) struct GeneratedCredential {
    password: Zeroizing<String>,
}

impl GeneratedCredential {
    pub(crate) fn generate() -> Result<Self> {
        let mut bytes = Zeroizing::new([0u8; PASSWORD_BYTES]);
        getrandom::getrandom(bytes.as_mut_slice())
            .map_err(|_| anyhow!("the operating system random source is unavailable"))?;
        Ok(Self {
            password: Zeroizing::new(
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes.as_slice()),
            ),
        })
    }

    pub(crate) fn basic_credentials(&self) -> String {
        format!("{USERNAME}:{}", self.password.as_str())
    }

    #[cfg(test)]
    pub(crate) fn password(&self) -> &str {
        self.password.as_str()
    }
}

#[derive(Serialize)]
struct Published<'a> {
    url: &'a str,
    username: &'a str,
    password: &'a str,
}

#[derive(Deserialize)]
struct Stored {
    password: String,
}

fn staging_path(file: &Path) -> Result<PathBuf> {
    let mut suffix = [0u8; 8];
    getrandom::getrandom(&mut suffix)
        .map_err(|_| anyhow!("the operating system random source is unavailable"))?;
    let name = format!(".{FILE_NAME}.{}.tmp", hex::encode(suffix));
    Ok(file.with_file_name(name))
}

#[cfg(unix)]
fn private_options() -> std::fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    options
}

#[cfg(not(unix))]
fn private_options() -> std::fs::OpenOptions {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    options
}

#[cfg(windows)]
fn create_private(path: &Path) -> Result<std::fs::File> {
    if crate::enrollment::elevation::engine_token_is_elevated() {
        return ellmgate_local_storage::machine_trust::create_administrators_only_file(path)
            .context("could not create the engine credential file for administrators only");
    }
    private_options()
        .open(path)
        .context("could not create the engine credential file")
}

#[cfg(not(windows))]
fn create_private(path: &Path) -> Result<std::fs::File> {
    private_options()
        .open(path)
        .context("could not create the engine credential file")
}

#[cfg(unix)]
fn restrict(handle: &std::fs::File) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    handle
        .set_permissions(std::fs::Permissions::from_mode(0o600))
        .context("could not restrict the engine credential file")
}

#[cfg(not(unix))]
fn restrict(_handle: &std::fs::File) -> Result<()> {
    Ok(())
}

fn write_private(path: &Path, body: &[u8]) -> Result<()> {
    let mut handle = create_private(path)?;
    restrict(&handle)?;
    handle
        .write_all(body)
        .and_then(|()| handle.sync_all())
        .context("could not write the engine credential file")
}

pub(crate) fn publish(file: &Path, url: &str, credential: &GeneratedCredential) -> Result<()> {
    let dir = file
        .parent()
        .ok_or_else(|| anyhow!("the engine credential file has no parent folder"))?;
    std::fs::create_dir_all(dir).context("could not create the engine state folder")?;
    let body = Zeroizing::new(
        serde_json::to_vec(&Published {
            url,
            username: USERNAME,
            password: credential.password.as_str(),
        })
        .context("could not encode the engine credential")?,
    );
    let staging = staging_path(file)?;
    let written = write_private(&staging, &body).and_then(|()| {
        std::fs::rename(&staging, file).context("could not publish the engine credential file")
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&staging);
    }
    written?;
    tracing::info!(
        event = "serve_credential",
        path = %file.display(),
        "the credential for this engine is in a private file; clients started without a password read it from there"
    );
    Ok(())
}

pub(crate) fn retire(file: &Path, credential: &GeneratedCredential) {
    let current = std::fs::read(file)
        .ok()
        .map(Zeroizing::new)
        .and_then(|bytes| serde_json::from_slice::<Stored>(&bytes).ok())
        .map(|stored| Zeroizing::new(stored.password));
    if current.is_some_and(|stored| stored.as_str() == credential.password.as_str()) {
        let _ = std::fs::remove_file(file);
    }
}

#[cfg(test)]
#[path = "serve_credential_tests.rs"]
mod tests;
