use anyhow::Result;

const RANDOM_NAME_BYTES: usize = 16;
#[cfg(unix)]
const CREATE_ATTEMPTS: usize = 8;
#[cfg(unix)]
const SYSTEM_TEMP: &str = "/tmp";

pub fn peer_allowed(
    peer_uid: u32,
    peer_pid: Option<i32>,
    our_uid: u32,
    engine_pid: Option<u32>,
) -> bool {
    if peer_uid != our_uid {
        return false;
    }
    match engine_pid {
        None => true,
        Some(expected) => {
            peer_pid.is_some_and(|pid| u32::try_from(pid).is_ok_and(|pid| pid == expected))
        }
    }
}

pub fn random_folder_name(prefix: &str) -> Result<String> {
    let mut random = [0u8; RANDOM_NAME_BYTES];
    getrandom::getrandom(&mut random)
        .map_err(|_| anyhow::anyhow!("the system random source is unavailable"))?;
    Ok(format!("{prefix}{}", hex::encode(random)))
}

#[cfg(unix)]
fn effective_uid() -> u32 {
    unsafe { libc::geteuid() }
}

#[cfg(unix)]
pub fn private_folder(candidate: &std::path::Path) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::MetadataExt;

    if !candidate.is_absolute() {
        return None;
    }
    let metadata = std::fs::symlink_metadata(candidate).ok()?;
    let private = metadata.file_type().is_dir()
        && metadata.uid() == effective_uid()
        && metadata.mode() & 0o077 == 0;
    private.then(|| candidate.to_path_buf())
}

#[cfg(target_os = "macos")]
fn operating_system_folder() -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;

    let length = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, std::ptr::null_mut(), 0) };
    if length == 0 {
        return None;
    }
    let mut buffer = vec![0 as libc::c_char; length];
    let written =
        unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buffer.as_mut_ptr(), length) };
    if written == 0 || written > length {
        return None;
    }
    let text = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) };
    let path = std::path::PathBuf::from(std::ffi::OsStr::from_bytes(text.to_bytes()));
    let trimmed = path
        .to_str()
        .map(|value| value.trim_end_matches('/'))
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or(path);
    Some(trimmed)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn operating_system_folder() -> Option<std::path::PathBuf> {
    Some(std::path::PathBuf::from(format!("/run/user/{}", unsafe {
        libc::getuid()
    })))
}

#[cfg(unix)]
pub fn user_runtime_base() -> std::path::PathBuf {
    operating_system_folder()
        .and_then(|folder| private_folder(&folder))
        .unwrap_or_else(|| std::path::PathBuf::from(SYSTEM_TEMP))
}

#[cfg(unix)]
pub fn create_private_runtime_dir(
    base: &std::path::Path,
    prefix: &str,
) -> Result<std::path::PathBuf> {
    use std::os::unix::fs::DirBuilderExt;

    for _ in 0..CREATE_ATTEMPTS {
        let dir = base.join(random_folder_name(prefix)?);
        match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {
                if private_folder(&dir).is_some() {
                    return Ok(dir);
                }
                let _ = std::fs::remove_dir(&dir);
                anyhow::bail!(
                    "the runtime folder {} is not private to the current user",
                    dir.display()
                );
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(anyhow::Error::new(error).context(format!(
                    "could not create a runtime folder under {}",
                    base.display()
                )));
            }
        }
    }
    anyhow::bail!(
        "could not allocate a unique runtime folder under {}",
        base.display()
    )
}

#[cfg(test)]
#[path = "user_runtime_tests.rs"]
mod tests;
