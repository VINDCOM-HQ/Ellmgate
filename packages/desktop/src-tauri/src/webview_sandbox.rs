use std::path::Path;

use ellmgate_local_storage::bwrap_probe;

#[cfg(any(target_os = "linux", test))]
pub(crate) const FORCE_SANDBOX: (&str, &str) = ("WEBKIT_FORCE_SANDBOX", "1");
#[cfg(any(target_os = "linux", test))]
pub(crate) const SANDBOX_BYPASS_VARIABLES: [&str; 4] = [
    "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS",
    "SNAP",
    "SNAP_NAME",
    "SNAP_REVISION",
];
pub(crate) const FLATPAK_MARKER: &str = "/.flatpak-info";
pub(crate) const CONTAINER_MARKER: &str = "/run/.containerenv";
pub(crate) const CONTAINER_PROBE_ARGS: [&str; 9] = [
    "--ro-bind",
    "/",
    "/",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--unshare-all",
    "true",
];

pub(crate) struct WebviewRefused;

#[cfg(any(target_os = "linux", test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct SandboxEnvironment {
    pub force: (&'static str, &'static str),
    pub cleared: Vec<&'static str>,
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn plan_sandbox_environment(
    lookup: impl Fn(&str) -> Option<String>,
) -> SandboxEnvironment {
    SandboxEnvironment {
        force: FORCE_SANDBOX,
        cleared: SANDBOX_BYPASS_VARIABLES
            .into_iter()
            .filter(|key| lookup(key).is_some())
            .collect(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Bypass {
    Flatpak,
    UnsupportedContainer,
    #[cfg(any(target_os = "linux", test))]
    NotEnforced,
}

impl Bypass {
    #[cfg(test)]
    pub(crate) const ALL: [Self; 3] =
        [Self::Flatpak, Self::UnsupportedContainer, Self::NotEnforced];

    pub(crate) const fn code(self) -> &'static str {
        match self {
            Self::Flatpak => "flatpak",
            Self::UnsupportedContainer => "container_unsupported",
            #[cfg(any(target_os = "linux", test))]
            Self::NotEnforced => "not_enforced",
        }
    }

    pub(crate) const fn host_setting(self) -> &'static str {
        match self {
            Self::Flatpak => {
                "Ellmgate is running inside Flatpak, where WebKitGTK does not start its bubblewrap sandbox"
            }
            Self::UnsupportedContainer => {
                "Ellmgate is running inside a container where bubblewrap cannot create a sandbox, so WebKitGTK would skip it"
            }
            #[cfg(any(target_os = "linux", test))]
            Self::NotEnforced => {
                "the installed WebKitGTK did not turn on its web process sandbox (Ellmgate needs WebKitGTK 2.46 or later)"
            }
        }
    }

    pub(crate) const fn advice(self) -> &'static str {
        match self {
            Self::Flatpak | Self::UnsupportedContainer => {
                "Run Ellmgate from its Debian or Ubuntu package directly on the host."
            }
            #[cfg(any(target_os = "linux", test))]
            Self::NotEnforced => "Ask your administrator to install the current WebKitGTK updates.",
        }
    }
}

pub(crate) fn host_bypass(
    exists: impl Fn(&str) -> bool,
    container_sandbox_works: impl FnOnce() -> bool,
) -> Option<Bypass> {
    if exists(FLATPAK_MARKER) {
        return Some(Bypass::Flatpak);
    }
    if exists(CONTAINER_MARKER) && !container_sandbox_works() {
        return Some(Bypass::UnsupportedContainer);
    }
    None
}

pub(crate) fn container_probe_command(bwrap: &Path) -> std::process::Command {
    bwrap_probe::bwrap_command(bwrap, &CONTAINER_PROBE_ARGS)
}

pub(crate) fn bypass_on_this_host(bwrap: &Path) -> Option<Bypass> {
    host_bypass(
        |path| Path::new(path).exists(),
        || bwrap_probe::run_bounded(container_probe_command(bwrap)),
    )
}

#[cfg(target_os = "linux")]
pub(crate) fn apply_sandbox_environment() -> Vec<crate::launch_env::LaunchNotice> {
    let plan = plan_sandbox_environment(|key| {
        std::env::var_os(key).map(|value| value.to_string_lossy().into_owned())
    });
    let notices = plan
        .cleared
        .iter()
        .map(|key| {
            crate::launch_env::LaunchNotice::Warning(format!(
                "[webview] ignoring {key}: the Ellmgate web view always runs in WebKit's sandbox"
            ))
        })
        .collect();
    for key in &plan.cleared {
        crate::launch_env::clear_process_variable(key);
    }
    crate::launch_env::set_process_variable(plan.force.0, plan.force.1);
    notices
}

#[cfg(target_os = "linux")]
pub(crate) fn confirm_enforced(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    use webkit2gtk::{WebContextExt, WebViewExt};

    let handle = app.clone();
    let scheduled = window.with_webview(move |platform| {
        let webview = platform.inner();
        let enforced = webview
            .context()
            .is_some_and(|context| context.is_sandbox_enabled());
        if enforced {
            return;
        }
        webview.terminate_web_process();
        refuse_unenforced(&handle);
    });
    if let Err(failure) = scheduled {
        tracing::error!("[webview] the web view sandbox could not be confirmed: {failure}");
        let handle = app.clone();
        if let Err(failure) = app.run_on_main_thread(move || refuse_unenforced(&handle)) {
            tracing::error!("[webview] the sandbox refusal could not be shown: {failure}");
        }
    }
}

#[cfg(target_os = "linux")]
fn refuse_unenforced(app: &tauri::AppHandle) {
    use tauri::Manager;

    app.manage(WebviewRefused);
    crate::startup_refusal::present(
        app,
        &crate::startup_refusal::Refusal::WebviewSandboxBypassed(Bypass::NotEnforced),
    );
}

#[cfg(test)]
#[path = "webview_sandbox_tests.rs"]
mod tests;
