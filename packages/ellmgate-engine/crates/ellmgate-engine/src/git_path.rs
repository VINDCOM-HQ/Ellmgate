use std::path::{Path, PathBuf};

pub(crate) fn native(path: &str) -> Option<String> {
    native_for(path, cfg!(windows))
}

pub(crate) fn native_for(path: &str, windows: bool) -> Option<String> {
    if !windows || !path.starts_with('/') || path.starts_with("//") {
        return Some(path.to_string());
    }
    let drive_rooted = path
        .strip_prefix("/cygdrive")
        .filter(|rest| rest.starts_with('/'))
        .unwrap_or(path);
    drive_path(drive_rooted)
}

fn drive_path(posix: &str) -> Option<String> {
    let rest = posix.strip_prefix('/')?;
    let (drive, tail) = rest.split_once('/').unwrap_or((rest, ""));
    let mut letters = drive.chars();
    let letter = letters.next().filter(char::is_ascii_alphabetic)?;
    if letters.next().is_some() {
        return None;
    }
    Some(format!("{}:/{tail}", letter.to_ascii_uppercase()))
}

fn resolved(target: &str, base: &Path) -> PathBuf {
    let native = native(target).unwrap_or_else(|| target.to_string());
    let target = Path::new(&native);
    if target.is_absolute() {
        target.to_path_buf()
    } else {
        base.join(target)
    }
}

const MAX_POINTER_BYTES: u64 = 4096;

fn pointer_text(path: &Path) -> Option<String> {
    match crate::capability::bounded_text(path, MAX_POINTER_BYTES) {
        crate::capability::Bounded::Text(text) => Some(text),
        _ => None,
    }
}

pub(crate) fn pointed_dir(file: &Path, base: &Path) -> Option<PathBuf> {
    let text = pointer_text(file)?;
    let target = text.lines().next()?.strip_prefix("gitdir:")?.trim();
    Some(resolved(target, base))
}

pub(crate) fn common_dir(git_dir: &Path) -> PathBuf {
    pointer_text(&git_dir.join("commondir"))
        .map(|text| resolved(text.trim(), git_dir))
        .unwrap_or_else(|| git_dir.to_path_buf())
}

pub(crate) fn git_dir(marker: &Path, worktree: &Path) -> Option<PathBuf> {
    if marker.is_dir() {
        Some(marker.to_path_buf())
    } else if marker.is_file() {
        pointed_dir(marker, worktree)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "git_path_tests.rs"]
mod tests;
