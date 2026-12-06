#[cfg(any(not(debug_assertions), test))]
use std::ffi::OsString;
#[cfg(any(not(debug_assertions), test))]
use std::path::{Path, PathBuf};

pub(crate) fn release_build() -> bool {
    !cfg!(debug_assertions)
}

pub(crate) fn saved_server_url_honoured(release: bool) -> bool {
    !release
}

#[cfg(any(not(unix), test))]
pub(crate) fn existing_server_reuse_allowed(release: bool) -> bool {
    !release
}

#[cfg(any(not(debug_assertions), test))]
pub(crate) fn verified_engine_from<E: std::fmt::Display>(
    executable: &Path,
    verify: impl Fn(&Path) -> Result<(), E>,
) -> Result<PathBuf, String> {
    let engine = ellmgate_local_storage::release_engine::release_engine_location(executable)
        .ok_or_else(|| String::from("the Ellmgate engine location could not be determined"))?;
    verify(&engine).map_err(|error| {
        format!(
            "The Ellmgate engine is missing or not protected by an administrator, so it was not started. Reinstall Ellmgate from your administrator. ({error:#})"
        )
    })?;
    Ok(engine)
}

#[cfg(not(debug_assertions))]
pub(crate) fn verified_release_engine() -> Result<PathBuf, String> {
    let executable = ellmgate_local_storage::release_engine::current_client_executable()
        .map_err(|error| format!("{error:#}"))?;
    verified_engine_from(
        &executable,
        ellmgate_local_storage::release_executable::verify_release_executable,
    )
}

#[cfg(any(not(debug_assertions), test))]
pub(crate) fn release_engine_env() -> Result<Vec<(OsString, OsString)>, String> {
    ellmgate_local_storage::sidecar_env::release_engine_env()
        .map_err(|error| format!("could not prepare the engine environment: {error:#}"))
}

#[cfg(any(all(unix, not(debug_assertions)), test))]
pub(crate) fn resolve_search_path<E: std::fmt::Display>(
    login_shell: Result<String, E>,
    system: Option<&str>,
) -> (String, Option<String>) {
    match login_shell {
        Ok(path) => (path, None),
        Err(error) => (
            ellmgate_local_storage::login_shell::fallback_search_path(system),
            Some(format!(
                "could not read PATH from the login shell ({error:#}); the engine uses the system PATH"
            )),
        ),
    }
}

#[cfg(all(unix, not(debug_assertions)))]
pub(crate) fn engine_search_path() -> String {
    static SEARCH_PATH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    SEARCH_PATH
        .get_or_init(|| {
            let system = std::env::var("PATH").ok();
            let (path, warning) = resolve_search_path(
                ellmgate_local_storage::login_shell::login_shell_search_path(
                    ellmgate_local_storage::login_shell::LOGIN_SHELL_TIMEOUT,
                ),
                system.as_deref(),
            );
            if let Some(warning) = warning {
                tracing::warn!("[engine] {warning}");
            }
            path
        })
        .clone()
}

#[cfg(not(debug_assertions))]
pub(crate) fn release_engine_launch_env() -> Result<Vec<(OsString, OsString)>, String> {
    let env = release_engine_env()?;
    #[cfg(unix)]
    let env = ellmgate_local_storage::sidecar_env::with_search_path(env, &engine_search_path());
    Ok(env)
}

#[cfg(any(not(unix), test))]
pub(crate) fn engine_port_argument(release: bool, development: impl FnOnce() -> u32) -> u32 {
    if release { 0 } else { development() }
}

pub(crate) async fn engine_requires_password(
    url: &str,
    password: &str,
) -> crate::engine_handshake::Probe {
    use crate::engine_handshake::Probe;
    let authenticated = crate::engine_endpoint::probe(url, Some(password)).await;
    if !authenticated.is_ready() {
        return authenticated;
    }
    if crate::engine_endpoint::engine_responds(url, None).await {
        Probe::NotReady
    } else {
        Probe::Ready
    }
}

#[cfg(test)]
#[path = "engine_launch_tests.rs"]
mod tests;
