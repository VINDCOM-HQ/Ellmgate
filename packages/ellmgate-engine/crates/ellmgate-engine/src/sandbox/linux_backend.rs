use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use ellmgate_local_storage::bwrap_probe::{self, Cause, UNAVAILABLE};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Backend {
    Bwrap(String),
    Firejail(String),
    Landlock(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BwrapState {
    Missing,
    Usable,
    Unusable(Cause),
}

pub(crate) fn decide(
    bwrap: BwrapState,
    firejail: impl FnOnce() -> Option<String>,
    landlock: impl FnOnce() -> Option<String>,
) -> Result<Option<Backend>, Cause> {
    match bwrap {
        BwrapState::Usable => Ok(None),
        BwrapState::Unusable(cause) => landlock().map(Backend::Landlock).map(Some).ok_or(cause),
        BwrapState::Missing => match firejail() {
            Some(binary) => Ok(Some(Backend::Firejail(binary))),
            None => landlock()
                .map(Backend::Landlock)
                .map(Some)
                .ok_or(Cause::BwrapMissing),
        },
    }
}

pub(crate) fn choose(
    bwrap: Option<String>,
    firejail: impl FnOnce() -> Option<String>,
    landlock: impl FnOnce() -> Option<String>,
) -> Result<Backend, Cause> {
    let state = match bwrap.as_deref() {
        None => BwrapState::Missing,
        Some(binary) => match probed(binary) {
            Ok(()) => BwrapState::Usable,
            Err(cause) => BwrapState::Unusable(cause),
        },
    };
    let chosen = decide(state, firejail, landlock)?;
    match (chosen, bwrap) {
        (Some(Backend::Landlock(binary)), _) => {
            if let BwrapState::Unusable(cause) = state {
                warn_landlock_fallback(cause);
            }
            Ok(Backend::Landlock(binary))
        }
        (Some(other), _) => Ok(other),
        (None, Some(binary)) => Ok(Backend::Bwrap(binary)),
        (None, None) => Err(Cause::BwrapMissing),
    }
}

type ProbeCache = Mutex<Option<(String, Result<(), Cause>)>>;

fn probe_cache() -> &'static ProbeCache {
    static CACHE: OnceLock<ProbeCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn probed(binary: &str) -> Result<(), Cause> {
    let Ok(mut cache) = probe_cache().lock() else {
        return bwrap_probe::assess(Some(Path::new(binary)));
    };
    if let Some((cached, result)) = cache.as_ref()
        && cached == binary
    {
        return *result;
    }
    let result = bwrap_probe::assess(Some(Path::new(binary)));
    *cache = Some((binary.to_string(), result));
    result
}

pub(crate) fn forget_probe() {
    if let Ok(mut cache) = probe_cache().lock() {
        *cache = None;
    }
}

pub(crate) fn bwrap_setup_failed(stderr: &str, exit_code: Option<i32>) -> bool {
    exit_code == Some(1) && stderr.trim_start().starts_with("bwrap:")
}

pub(crate) fn refusal(cause: Cause) -> String {
    format!(
        "{UNAVAILABLE}: {}: {}. Commands that need the sandbox are refused until an administrator changes this host setting",
        cause.code(),
        cause.host_setting()
    )
}

fn first_time(seen: &'static OnceLock<Mutex<HashSet<Cause>>>, cause: Cause) -> bool {
    seen.get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map(|mut seen| seen.insert(cause))
        .unwrap_or(true)
}

pub(crate) fn report_refusal(cause: Cause) {
    tracing::error!(
        code = UNAVAILABLE,
        cause = cause.code(),
        "{}",
        refusal(cause)
    );
    static REPORTED: OnceLock<Mutex<HashSet<Cause>>> = OnceLock::new();
    if first_time(&REPORTED, cause) {
        crate::audit::client::record_engine_policy_violation(&cause.audit_reason(UNAVAILABLE));
    }
}

fn warn_landlock_fallback(cause: Cause) {
    static WARNED: OnceLock<Mutex<HashSet<Cause>>> = OnceLock::new();
    if first_time(&WARNED, cause) {
        tracing::warn!(
            cause = cause.code(),
            "bubblewrap cannot create its sandbox on this host ({}); agent commands run in the Landlock and seccomp sandbox instead",
            cause.host_setting()
        );
    }
}

pub(crate) fn warn_egress_denied() {
    static WARNED: OnceLock<()> = OnceLock::new();
    if WARNED.set(()).is_ok() {
        tracing::warn!(
            "the Landlock sandbox cannot route commands through the network egress proxy, so commands under an egress policy run with no network"
        );
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn landlock_abi() -> i64 {
    unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<libc::c_void>(),
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    }
}

#[cfg(target_os = "linux")]
const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1;

#[cfg(not(target_os = "linux"))]
pub(crate) fn landlock_abi() -> i64 {
    -1
}

pub(crate) fn landlock_usable() -> Option<String> {
    if landlock_abi() < 1 {
        return None;
    }
    ellmgate_process_self::image_path()
        .ok()
        .filter(|path| path.is_absolute())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
#[path = "linux_backend_tests.rs"]
mod tests;
