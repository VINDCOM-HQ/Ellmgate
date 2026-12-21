use std::ffi::{OsStr, OsString};

use anyhow::Result;

pub type EnvPair = (OsString, OsString);

const INHERITED: &[&str] = &[
    "PATH",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "COLORTERM",
    "ELLMGATE_ENGINE_TLS_CERT_FILE",
    "ELLMGATE_ENGINE_TLS_KEY_FILE",
];

#[cfg(target_os = "windows")]
const PLATFORM_INHERITED: &[&str] = &[
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "APPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "COMMONPROGRAMW6432",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
];

#[cfg(not(target_os = "windows"))]
const PLATFORM_INHERITED: &[&str] = &[
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "SSH_AUTH_SOCK",
];

const LOCALE_PREFIX: &str = "LC_";

fn canonical(name: &str) -> String {
    if cfg!(target_os = "windows") {
        name.to_ascii_uppercase()
    } else {
        name.to_string()
    }
}

pub fn inherited(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    let name = canonical(name);
    INHERITED.contains(&name.as_str())
        || PLATFORM_INHERITED.contains(&name.as_str())
        || (name.starts_with(LOCALE_PREFIX) && name.len() > LOCALE_PREFIX.len())
}

pub fn inherited_engine_env(vars: impl IntoIterator<Item = EnvPair>) -> Vec<EnvPair> {
    vars.into_iter()
        .filter(|(name, _)| inherited(name))
        .collect()
}

pub fn release_engine_env() -> Result<Vec<EnvPair>> {
    let mut env = inherited_engine_env(std::env::vars_os());
    env.extend(account_env()?);
    Ok(env)
}

pub fn with_search_path(env: Vec<EnvPair>, search_path: &str) -> Vec<EnvPair> {
    env.into_iter()
        .filter(|(name, _)| {
            name.to_str()
                .is_none_or(|name| canonical(name) != canonical("PATH"))
        })
        .chain(std::iter::once(pair("PATH", search_path)))
        .collect()
}

fn pair(name: &str, value: impl Into<OsString>) -> EnvPair {
    (OsString::from(name), value.into())
}

#[cfg(unix)]
fn account_env() -> Result<Vec<EnvPair>> {
    let name = crate::os_account::account_name()?;
    let mut env = vec![
        pair("HOME", crate::managed_paths::account_home()?),
        pair("USER", name.clone()),
        pair("LOGNAME", name),
    ];
    if let Ok(shell) = crate::account_home::account_shell() {
        env.push(pair("SHELL", shell));
    }
    Ok(env)
}

#[cfg(target_os = "windows")]
fn account_env() -> Result<Vec<EnvPair>> {
    Ok(vec![
        pair("USERNAME", crate::os_account::account_name()?),
        pair("USERPROFILE", crate::managed_paths::account_home()?),
        pair("LOCALAPPDATA", crate::managed_paths::local_app_data()?),
    ])
}

#[cfg(not(any(unix, target_os = "windows")))]
fn account_env() -> Result<Vec<EnvPair>> {
    anyhow::bail!("no engine environment is defined for this operating system")
}

#[cfg(test)]
#[path = "sidecar_env_tests.rs"]
mod tests;
