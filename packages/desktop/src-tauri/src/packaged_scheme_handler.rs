use std::path::{Path, PathBuf};

use serde_json::Value;

const DEFAULT_DATA_DIRS: &str = "/usr/local/share:/usr/share";
const DESKTOP_ENTRY_GROUP: &str = "[Desktop Entry]";
const DESKTOP_ENTRY_SUFFIX: &str = ".desktop";
const SCHEME_HANDLER_PREFIX: &str = "x-scheme-handler/";

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct DesktopEntry {
    program: String,
    mime_types: Vec<String>,
}

impl DesktopEntry {
    fn handles_scheme(&self, scheme: &str) -> bool {
        let wanted = format!("{SCHEME_HANDLER_PREFIX}{scheme}");
        self.mime_types
            .iter()
            .any(|mime_type| mime_type.eq_ignore_ascii_case(&wanted))
    }
}

pub(crate) fn configured_schemes(plugin_config: &Value) -> Vec<String> {
    let protocols: Vec<&Value> = match plugin_config.get("desktop") {
        Some(Value::Array(list)) => list.iter().collect(),
        Some(one) => vec![one],
        None => Vec::new(),
    };
    protocols
        .into_iter()
        .filter_map(|protocol| protocol.get("schemes").and_then(Value::as_array))
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

pub(crate) fn data_dirs(xdg_data_dirs: Option<&str>) -> Vec<PathBuf> {
    let listed = xdg_data_dirs
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(DEFAULT_DATA_DIRS);
    absolute_entries(listed)
}

pub(crate) fn search_path(path: Option<&str>) -> Vec<PathBuf> {
    path.map(absolute_entries).unwrap_or_default()
}

fn absolute_entries(listed: &str) -> Vec<PathBuf> {
    listed
        .split(':')
        .filter(|entry| entry.starts_with('/'))
        .map(PathBuf::from)
        .collect()
}

fn exec_program(exec: &str) -> Option<&str> {
    let exec = exec.trim_start();
    let program = match exec.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next(),
        None => exec.split_whitespace().next(),
    };
    program.filter(|program| !program.is_empty())
}

pub(crate) fn parse_desktop_entry(contents: &str) -> Option<DesktopEntry> {
    let mut in_entry_group = false;
    let mut program = None;
    let mut mime_types = Vec::new();
    let mut hidden = false;
    for line in contents.lines().map(str::trim) {
        if line.starts_with('[') {
            in_entry_group = line == DESKTOP_ENTRY_GROUP;
            continue;
        }
        let Some((key, value)) = line.split_once('=').filter(|_| in_entry_group) else {
            continue;
        };
        match key.trim() {
            "Exec" => program = exec_program(value).map(str::to_owned),
            "MimeType" => {
                mime_types = value
                    .split(';')
                    .map(str::trim)
                    .filter(|mime_type| !mime_type.is_empty())
                    .map(str::to_owned)
                    .collect();
            }
            "Hidden" => hidden = value.trim() == "true",
            _ => {}
        }
    }
    program.filter(|_| !hidden).map(|program| DesktopEntry {
        program,
        mime_types,
    })
}

fn resolve_program(program: &str, search_path: &[PathBuf]) -> Option<PathBuf> {
    let candidate = Path::new(program);
    if candidate.is_absolute() {
        return Some(candidate.to_path_buf());
    }
    if candidate.components().count() != 1 {
        return None;
    }
    search_path
        .iter()
        .map(|dir| dir.join(candidate))
        .find(|path| path.is_file())
}

fn same_file(left: &Path, right: &Path) -> bool {
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn entries_in(applications: &Path) -> Vec<DesktopEntry> {
    let Ok(listing) = std::fs::read_dir(applications) else {
        return Vec::new();
    };
    listing
        .filter_map(Result::ok)
        .map(|item| item.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(DESKTOP_ENTRY_SUFFIX))
        })
        .filter_map(|path| std::fs::read_to_string(path).ok())
        .filter_map(|contents| parse_desktop_entry(&contents))
        .collect()
}

pub(crate) fn schemes_handled_by_installed_entries(
    data_dirs: &[PathBuf],
    search_path: &[PathBuf],
    executable: &Path,
    schemes: &[String],
) -> bool {
    let launching_this_app: Vec<DesktopEntry> = data_dirs
        .iter()
        .flat_map(|dir| entries_in(&dir.join("applications")))
        .filter(|entry| {
            resolve_program(&entry.program, search_path)
                .is_some_and(|program| same_file(&program, executable))
        })
        .collect();
    schemes.iter().all(|scheme| {
        launching_this_app
            .iter()
            .any(|entry| entry.handles_scheme(scheme))
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn installed_package_handles_schemes(app: &tauri::AppHandle) -> bool {
    let Ok(executable) = tauri::utils::platform::current_exe() else {
        return false;
    };
    let schemes = app
        .config()
        .plugins
        .0
        .get("deep-link")
        .map(configured_schemes)
        .unwrap_or_default();
    let xdg_data_dirs = std::env::var("XDG_DATA_DIRS").ok();
    let path = std::env::var("PATH").ok();
    schemes_handled_by_installed_entries(
        &data_dirs(xdg_data_dirs.as_deref()),
        &search_path(path.as_deref()),
        &executable,
        &schemes,
    )
}

#[cfg(test)]
#[path = "packaged_scheme_handler_tests.rs"]
mod tests;
