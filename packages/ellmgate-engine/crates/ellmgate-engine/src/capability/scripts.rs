use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_SCRIPT_BYTES: u64 = 1024 * 1024;

pub(super) fn resolve_in(cwd: &str, path: &str) -> PathBuf {
    let candidate = Path::new(path);
    if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        Path::new(cwd).join(candidate)
    }
}

pub(super) fn read_script_text(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SCRIPT_BYTES {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_SCRIPT_BYTES).read_to_end(&mut bytes).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub(crate) type ScriptRead = (PathBuf, Option<String>);

pub(crate) fn current_text(path: &Path) -> Option<String> {
    read_script_text(path)
}
