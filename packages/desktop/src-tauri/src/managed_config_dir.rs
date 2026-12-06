use std::ffi::OsString;
use std::path::{Component, PathBuf};

#[cfg(debug_assertions)]
const OVERRIDE_ENV: &str = "ELLMGATE_MANAGED_CONFIG_DIR";

fn absolute_override(value: OsString) -> Result<PathBuf, String> {
    let path = PathBuf::from(value);
    let has_parent = path
        .components()
        .any(|component| matches!(component, Component::ParentDir));
    if path.as_os_str().is_empty() || !path.is_absolute() || has_parent {
        return Err(format!(
            "ELLMGATE_MANAGED_CONFIG_DIR must be an absolute path; refusing {:?}",
            path.display()
        ));
    }
    Ok(path)
}

fn absolute_base(base: Option<PathBuf>) -> Result<PathBuf, String> {
    base.filter(|path| path.is_absolute()).ok_or_else(|| {
        String::from(
            "Could not resolve an absolute managed config directory: no absolute home or config directory is available",
        )
    })
}

pub(crate) fn resolve_managed_config_dir(
    override_dir: Option<OsString>,
    system: impl FnOnce() -> Option<PathBuf>,
) -> Result<PathBuf, String> {
    match override_dir {
        Some(value) => absolute_override(value),
        None => absolute_base(system()),
    }
}

#[cfg(debug_assertions)]
fn development_override() -> Option<OsString> {
    std::env::var_os(OVERRIDE_ENV)
}

#[cfg(not(debug_assertions))]
fn development_override() -> Option<OsString> {
    None
}

pub(crate) fn user_managed_dir() -> Result<PathBuf, String> {
    resolve_managed_config_dir(development_override(), || {
        ellmgate_local_storage::layout::UserLayout::resolve()
            .ok()
            .map(|layout| layout.managed)
    })
}

#[cfg(test)]
#[path = "managed_config_dir_tests.rs"]
mod tests;
