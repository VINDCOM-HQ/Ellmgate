use std::path::{Component, Path, PathBuf};

const MAX_LINK_HOPS: u32 = 40;

fn refused(message: &str) -> String {
    format!("Path rejected: {message}")
}

fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
}

fn link_target(link: &Path, parent: &Path) -> Result<PathBuf, String> {
    let target = std::fs::read_link(link).map_err(|_| refused("a link could not be read"))?;
    let target = dunce::simplified(&target).to_path_buf();
    Ok(if target.is_absolute() {
        target
    } else {
        parent.join(target)
    })
}

fn resolve_bounded(path: &Path, hops: &mut u32) -> Result<PathBuf, String> {
    let mut resolved = PathBuf::new();
    let mut missing = false;
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => resolved.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir if missing => {
                return Err(refused("it uses .. below a location that does not exist"));
            }
            Component::ParentDir => {
                resolved.pop();
            }
            Component::Normal(name) => {
                let next = resolved.join(name);
                if !missing && is_link(&next) {
                    if *hops == 0 {
                        return Err(refused("it goes through too many links"));
                    }
                    *hops -= 1;
                    resolved = resolve_bounded(&link_target(&next, &resolved)?, hops)?;
                } else if missing || std::fs::symlink_metadata(&next).is_ok() {
                    resolved = next;
                } else {
                    missing = true;
                    resolved = dunce::canonicalize(&resolved)
                        .unwrap_or(resolved)
                        .join(name);
                }
            }
        }
    }
    Ok(if missing {
        resolved
    } else {
        dunce::canonicalize(&resolved).unwrap_or(resolved)
    })
}

pub fn resolve(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(refused("it is not an absolute path"));
    }
    let mut hops = MAX_LINK_HOPS;
    resolve_bounded(path, &mut hops)
}

pub fn resolve_from(cwd: &str, raw: &str) -> Result<PathBuf, String> {
    resolve(&super::resolve_path(cwd, raw))
}

fn canonical_roots(roots: &[&str]) -> Vec<PathBuf> {
    roots
        .iter()
        .filter(|root| !root.is_empty())
        .filter_map(|root| dunce::canonicalize(root).ok())
        .filter(|root| root.parent().is_some())
        .collect()
}

pub fn is_inside(path: &Path, roots: &[&str]) -> bool {
    canonical_roots(roots)
        .iter()
        .any(|root| path.starts_with(root))
}

const NAME_SURROGATE_BIT: u32 = 0x2000_0000;
const IO_REPARSE_TAG_APPEXECLINK: u32 = 0x8000_001B;

pub fn reparse_tag_is_data_only(tag: u32) -> bool {
    tag & NAME_SURROGATE_BIT == 0 && tag != IO_REPARSE_TAG_APPEXECLINK
}

pub(crate) fn denied(message: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::PermissionDenied, refused(message))
}

fn temp_name(path: &Path) -> std::io::Result<String> {
    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce)
        .map_err(|_| denied("no randomness for a temporary file name"))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(format!(".{name}.ellmgate-{}.tmp", hex::encode(nonce)))
}

pub fn write_file(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    platform::write_atomic(path, contents, &temp_name(path)?)
}

pub fn read_file(path: &Path) -> std::io::Result<Vec<u8>> {
    platform::read(path, None)
}

pub(crate) fn read_file_bounded(path: &Path, max_bytes: u64) -> std::io::Result<Vec<u8>> {
    let bytes = platform::read(path, Some(max_bytes))?;
    if bytes.len() as u64 > max_bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "File exceeds the repository index size limit",
        ));
    }
    Ok(bytes)
}

pub fn read_to_string(path: &Path) -> std::io::Result<String> {
    String::from_utf8(read_file(path)?)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
}

pub fn create_dirs(path: &Path) -> std::io::Result<()> {
    let mut ancestors: Vec<&Path> = path
        .ancestors()
        .take_while(|ancestor| std::fs::symlink_metadata(ancestor).is_err())
        .collect();
    ancestors.reverse();
    for ancestor in ancestors {
        platform::create_dir(ancestor)?;
    }
    Ok(())
}

pub fn create_parent_dirs(path: &Path) -> std::io::Result<()> {
    match path.parent() {
        Some(parent) => create_dirs(parent),
        None => Ok(()),
    }
}

pub fn remove_file(path: &Path) -> std::io::Result<()> {
    platform::remove(path)
}

pub fn file_identity(path: &Path) -> std::io::Result<(u64, u64)> {
    platform::file_identity(path)
}

#[cfg(windows)]
#[path = "path_guard_windows.rs"]
mod platform;

#[cfg(unix)]
#[path = "path_guard_unix.rs"]
mod platform;

#[cfg(test)]
#[path = "path_guard_tests.rs"]
mod tests;
