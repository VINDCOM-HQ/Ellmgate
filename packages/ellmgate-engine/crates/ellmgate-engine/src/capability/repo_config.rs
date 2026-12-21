use std::path::{Path, PathBuf};

use super::classes::RepositoryCode;

const MAX_CONFIG_BYTES: u64 = 1024 * 1024;

struct GitDirs {
    git_dir: PathBuf,
    common_dir: PathBuf,
}

fn git_dirs(start: &Path) -> Option<GitDirs> {
    let mut current = Some(start);
    while let Some(directory) = current {
        if let Some(git_dir) = crate::git_path::git_dir(&directory.join(".git"), directory) {
            let common_dir = crate::git_path::common_dir(&git_dir);
            return Some(GitDirs {
                git_dir,
                common_dir,
            });
        }
        current = directory.parent();
    }
    None
}

fn unquote(value: &str) -> String {
    value.trim().trim_matches('"').to_string()
}

fn is_boolean(value: &str) -> bool {
    matches!(
        value.to_lowercase().as_str(),
        "" | "true" | "false" | "yes" | "no" | "on" | "off" | "1" | "0"
    )
}

fn risky_setting(section: &str, subsection: Option<&str>, key: &str, value: &str) -> bool {
    match (section, subsection.is_some(), key) {
        (
            "core",
            false,
            "pager"
            | "hookspath"
            | "sshcommand"
            | "editor"
            | "askpass"
            | "gitproxy"
            | "alternaterefscommand",
        ) => true,
        ("core", false, "fsmonitor") => {
            !matches!(value.to_lowercase().as_str(), "false" | "0" | "no" | "off")
        }
        ("pager", _, _) => !is_boolean(value),
        ("alias", _, _) => value.trim_start().starts_with('!'),
        ("diff", false, "external") => true,
        ("diff", true, "textconv" | "command") => true,
        ("difftool" | "mergetool", _, "cmd") => true,
        ("filter", _, "clean" | "smudge" | "process") => true,
        ("merge", true, "driver") => true,
        ("credential", _, "helper") => true,
        ("sequence", _, "editor") => true,
        ("interactive", _, "difffilter") => true,
        ("gpg", _, "program") => true,
        ("uploadpack", _, "packobjectshook") => true,
        ("remote", true, "uploadpack" | "receivepack") => true,
        ("protocol", _, "allow") => value.eq_ignore_ascii_case("always"),
        ("submodule", true, "update") => value.trim_start().starts_with('!'),
        ("url", true, "insteadof" | "pushinsteadof") => true,
        ("include", false, "path") | ("includeif", true, "path") => true,
        _ => false,
    }
}

fn section_header(line: &str) -> Option<(String, Option<String>)> {
    let inner = line.strip_prefix('[')?.split(']').next()?.trim();
    if let Some((name, rest)) = inner.split_once(char::is_whitespace) {
        return Some((name.to_lowercase(), Some(unquote(rest))));
    }
    match inner.split_once('.') {
        Some((name, sub)) => Some((name.to_lowercase(), Some(sub.to_string()))),
        None => Some((inner.to_lowercase(), None)),
    }
}

fn file_runs_code(file: &Path) -> bool {
    let text = match bounded_text(file, MAX_CONFIG_BYTES) {
        Bounded::Text(text) => text,
        Bounded::Missing => return false,
        Bounded::Refused => return true,
    };
    let mut section = String::new();
    let mut subsection: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            match section_header(line) {
                Some((name, sub)) => {
                    section = name;
                    subsection = sub;
                }
                None => return true,
            }
            continue;
        }
        let (key, value) = match line.split_once('=') {
            Some((key, value)) => (key.trim().to_lowercase(), value.trim().to_string()),
            None => (line.to_lowercase(), String::new()),
        };
        if matches!(section.as_str(), "include" | "includeif") && key == "path" {
            return true;
        }
        if risky_setting(&section, subsection.as_deref(), &key, &unquote(&value)) {
            return true;
        }
    }
    false
}

fn has_hooks(hooks: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(hooks) else {
        return false;
    };
    entries.filter_map(Result::ok).any(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        !name.ends_with(".sample") && entry.path().is_file()
    })
}

pub(crate) fn toplevel(directory: &Path) -> Option<PathBuf> {
    let mut current = Some(directory);
    while let Some(candidate) = current {
        if candidate.join(".git").exists() {
            return Some(candidate.to_path_buf());
        }
        current = candidate.parent();
    }
    None
}

pub(crate) fn repository_code(directory: &Path) -> RepositoryCode {
    let Some(dirs) = git_dirs(directory) else {
        return RepositoryCode::None;
    };
    let configs = [
        dirs.common_dir.join("config"),
        dirs.git_dir.join("config"),
        dirs.git_dir.join("config.worktree"),
    ];
    if configs.iter().any(|config| file_runs_code(config)) {
        return RepositoryCode::Config;
    }
    if has_hooks(&dirs.common_dir.join("hooks")) {
        return RepositoryCode::Hooks;
    }
    RepositoryCode::None
}

#[cfg(test)]
#[path = "repo_config_tests.rs"]
mod tests;

pub(crate) fn risky_key(key: &str, value: &str) -> bool {
    let parts: Vec<&str> = key.split('.').collect();
    let (Some(section), Some(name)) = (parts.first(), parts.last()) else {
        return false;
    };
    if parts.len() < 2 {
        return false;
    }
    let subsection = (parts.len() > 2).then(|| parts[1..parts.len() - 1].join("."));
    risky_setting(
        &section.to_lowercase(),
        subsection.as_deref(),
        &name.to_lowercase(),
        value,
    )
}

pub(crate) enum Bounded {
    Text(String),
    Missing,
    Refused,
}

const SPECIAL_ROOTS: [&str; 3] = ["/proc", "/sys", "/dev"];

pub(crate) fn special(path: &Path) -> bool {
    let text = path.to_string_lossy().replace('\\', "/");
    crate::protected_locations::remote(&text)
        || SPECIAL_ROOTS
            .iter()
            .any(|root| text == *root || text.starts_with(&format!("{root}/")))
}

#[cfg(unix)]
fn open_plain(path: &Path) -> Option<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)
        .ok()
}

#[cfg(not(unix))]
fn open_plain(path: &Path) -> Option<std::fs::File> {
    std::fs::File::open(path).ok()
}

pub(crate) fn bounded_text(path: &Path, limit: u64) -> Bounded {
    use std::io::Read;
    if special(path) {
        return Bounded::Refused;
    }
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Bounded::Missing,
        Err(_) => return Bounded::Refused,
    };
    if !metadata.is_file() || metadata.len() > limit {
        return Bounded::Refused;
    }
    let Some(file) = open_plain(path) else {
        return Bounded::Refused;
    };
    let opened = file.metadata();
    if !opened.is_ok_and(|opened| opened.is_file() && opened.len() <= limit) {
        return Bounded::Refused;
    }
    let mut text = String::new();
    match file.take(limit + 1).read_to_string(&mut text) {
        Ok(read) if (read as u64) <= limit => Bounded::Text(text),
        _ => Bounded::Refused,
    }
}

pub(crate) fn config_dirs(start: &Path) -> Option<(PathBuf, PathBuf)> {
    git_dirs(start).map(|dirs| (dirs.git_dir, dirs.common_dir))
}
