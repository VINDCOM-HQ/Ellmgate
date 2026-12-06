pub const FLOW_ENV: &str = "ELLMGATE_SSO_FLOW";

pub const INVALID_SETTING: &str =
    "ELLMGATE_SSO_FLOW must be auto, loopback or device. Sign-in is blocked until it is corrected.";

const SSH_VARIABLES: [&str; 2] = ["SSH_CONNECTION", "SSH_TTY"];
const DISPLAY_VARIABLES: [&str; 2] = ["DISPLAY", "WAYLAND_DISPLAY"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlowSetting {
    Auto,
    Loopback,
    Device,
}

pub fn parse_setting(raw: Option<&str>) -> Result<FlowSetting, String> {
    match raw {
        None | Some("") | Some("auto") => Ok(FlowSetting::Auto),
        Some("loopback") => Ok(FlowSetting::Loopback),
        Some("device") => Ok(FlowSetting::Device),
        Some(_) => Err(String::from(INVALID_SETTING)),
    }
}

pub fn setting_from_env() -> Option<String> {
    setting_from_lookup(cfg!(debug_assertions), |name| {
        std::env::var_os(name).map(|value| value.to_string_lossy().into_owned())
    })
}

pub fn setting_from_lookup(
    development: bool,
    lookup: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    development.then(|| lookup(FLOW_ENV)).flatten()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Surroundings {
    pub ssh: bool,
    pub display: bool,
    pub browser_opener: bool,
}

fn present(lookup: &impl Fn(&str) -> Option<String>, names: &[&str]) -> bool {
    names
        .iter()
        .any(|name| lookup(name).is_some_and(|value| !value.is_empty()))
}

impl Surroundings {
    pub fn from_lookup(
        lookup: impl Fn(&str) -> Option<String>,
        windowed_platform: bool,
        browser_opener: bool,
    ) -> Self {
        Self {
            ssh: present(&lookup, &SSH_VARIABLES),
            display: windowed_platform || present(&lookup, &DISPLAY_VARIABLES),
            browser_opener,
        }
    }

    pub fn detect() -> Self {
        Self::from_lookup(
            |name| std::env::var(name).ok(),
            cfg!(any(target_os = "macos", target_os = "windows")),
            browser_opener_installed(),
        )
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn browser_opener_installed() -> bool {
    true
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn browser_opener_installed() -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|directory| directory.join("xdg-open").is_file())
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceReason {
    Requested,
    Ssh,
    NoBrowser,
    PortsBusy,
    BrowserFailed,
}

impl DeviceReason {
    pub fn explanation(self) -> &'static str {
        match self {
            Self::Requested => "Device sign-in was requested with ELLMGATE_SSO_FLOW=device.",
            Self::Ssh => "This is an SSH session, so a browser on this machine cannot be used.",
            Self::NoBrowser => "No display or browser was found on this machine.",
            Self::PortsBusy => "The local sign-in ports are all in use.",
            Self::BrowserFailed => "The browser could not be opened on this machine.",
        }
    }
}

pub enum Selected<L> {
    Loopback(L),
    Device(DeviceReason),
}

pub fn device_before_binding(
    setting: FlowSetting,
    surroundings: Surroundings,
) -> Option<DeviceReason> {
    match setting {
        FlowSetting::Device => Some(DeviceReason::Requested),
        FlowSetting::Loopback => None,
        FlowSetting::Auto if surroundings.ssh => Some(DeviceReason::Ssh),
        FlowSetting::Auto if !surroundings.display || !surroundings.browser_opener => {
            Some(DeviceReason::NoBrowser)
        }
        FlowSetting::Auto => None,
    }
}

pub fn after_binding<L>(
    setting: FlowSetting,
    bound: Result<L, String>,
) -> Result<Selected<L>, String> {
    match (bound, setting) {
        (Ok(listener), _) => Ok(Selected::Loopback(listener)),
        (Err(_), FlowSetting::Auto) => Ok(Selected::Device(DeviceReason::PortsBusy)),
        (Err(message), _) => Err(message),
    }
}

pub fn falls_back_when_browser_fails(setting: FlowSetting) -> bool {
    setting == FlowSetting::Auto
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
