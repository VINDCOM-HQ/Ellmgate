use std::path::{Path, PathBuf};

use super::classes::RepositoryCode;

const MAX_INCLUDE_DEPTH: usize = 5;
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

fn include_target(value: &str, file: &Path) -> PathBuf {
    let value = unquote(value);
    if let Some(rest) = value.strip_prefix("~/") {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap_or_default();
        return home.join(rest);
    }
    let target = PathBuf::from(&value);
    if target.is_absolute() {
        target
    } else {
        file.parent()
            .map(|parent| parent.join(&target))
            .unwrap_or(target)
    }
}

fn file_runs_code(file: &Path, depth: usize) -> bool {
    let Ok(metadata) = std::fs::metadata(file) else {
        return false;
    };
    if metadata.len() > MAX_CONFIG_BYTES {
        return true;
    }
    let Ok(text) = std::fs::read_to_string(file) else {
        return true;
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
            if depth >= MAX_INCLUDE_DEPTH {
                return true;
            }
            let target = include_target(&value, file);
            if !target.is_file() || file_runs_code(&target, depth + 1) {
                return true;
            }
            continue;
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
    if configs.iter().any(|config| file_runs_code(config, 0)) {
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
