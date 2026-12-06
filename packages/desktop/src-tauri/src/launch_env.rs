const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];
const PROXY_EXCLUSION_KEYS: [&str; 2] = ["NO_PROXY", "no_proxy"];

pub(crate) fn proxy_exclusions_with_loopback(current: &str) -> String {
    let existing: Vec<&str> = current
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .collect();
    let missing = LOOPBACK_HOSTS.iter().copied().filter(|host| {
        !existing
            .iter()
            .any(|entry| entry.eq_ignore_ascii_case(host))
    });
    existing
        .iter()
        .copied()
        .chain(missing)
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(any(target_os = "linux", test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct DisplayBackendPlan {
    pub defaults: Vec<(&'static str, &'static str)>,
    pub notice: Option<&'static str>,
}

#[cfg(any(target_os = "linux", test))]
fn truthy(value: &str) -> bool {
    ["1", "true", "yes"]
        .iter()
        .any(|accepted| value.eq_ignore_ascii_case(accepted))
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn plan_display_backend(lookup: impl Fn(&str) -> Option<String>) -> DisplayBackendPlan {
    let wayland_session = lookup("WAYLAND_DISPLAY").is_some()
        || lookup("XDG_SESSION_TYPE").is_some_and(|kind| kind.eq_ignore_ascii_case("wayland"));
    if !wayland_session {
        return DisplayBackendPlan {
            defaults: Vec::new(),
            notice: None,
        };
    }
    if lookup("ELLMGATE_ALLOW_WAYLAND").is_some_and(|value| truthy(&value)) {
        return DisplayBackendPlan {
            defaults: Vec::new(),
            notice: Some("Running natively on Wayland because ELLMGATE_ALLOW_WAYLAND is set."),
        };
    }
    if lookup("DISPLAY").is_some() {
        return DisplayBackendPlan {
            defaults: vec![
                ("WINIT_UNIX_BACKEND", "x11"),
                ("GDK_BACKEND", "x11"),
                ("WEBKIT_DISABLE_DMABUF_RENDERER", "1"),
            ],
            notice: Some(
                "Using XWayland for the Ellmgate window; set ELLMGATE_ALLOW_WAYLAND=1 to run natively on Wayland.",
            ),
        };
    }
    DisplayBackendPlan {
        defaults: vec![("WEBKIT_DISABLE_DMABUF_RENDERER", "1")],
        notice: Some(
            "No X11 display is available, so the Ellmgate window stays on Wayland with DMA-BUF rendering off.",
        ),
    }
}

pub(crate) fn set_process_variable(key: &str, value: &str) {
    unsafe { std::env::set_var(key, value) };
}

#[cfg(target_os = "linux")]
pub(crate) fn clear_process_variable(key: &str) {
    unsafe { std::env::remove_var(key) };
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchNotice {
    Info(String),
    Warning(String),
}

pub fn prepare_launch_environment() -> Vec<LaunchNotice> {
    for key in PROXY_EXCLUSION_KEYS {
        let current = std::env::var(key).unwrap_or_default();
        set_process_variable(key, &proxy_exclusions_with_loopback(&current));
    }
    platform_launch_environment()
}

#[cfg(target_os = "linux")]
fn platform_launch_environment() -> Vec<LaunchNotice> {
    let mut notices = crate::webview_sandbox::apply_sandbox_environment();
    let plan = plan_display_backend(|key| std::env::var(key).ok());
    for (key, value) in plan.defaults {
        if std::env::var_os(key).is_none() {
            set_process_variable(key, value);
        }
    }
    if let Some(notice) = plan.notice {
        notices.push(LaunchNotice::Info(notice.to_string()));
    }
    notices
}

#[cfg(not(target_os = "linux"))]
fn platform_launch_environment() -> Vec<LaunchNotice> {
    Vec::new()
}

pub fn log_launch_notices(notices: &[LaunchNotice]) {
    for notice in notices {
        match notice {
            LaunchNotice::Info(text) => tracing::info!("{text}"),
            LaunchNotice::Warning(text) => tracing::warn!("{text}"),
        }
    }
}

#[cfg(test)]
#[path = "launch_env_tests.rs"]
mod tests;
