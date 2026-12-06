use super::*;

fn lookup(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.to_string())
    }
}

const LOCAL: Surroundings = Surroundings {
    ssh: false,
    display: true,
    browser_opener: true,
};

#[test]
fn the_setting_defaults_to_auto() {
    assert_eq!(parse_setting(None), Ok(FlowSetting::Auto));
    assert_eq!(parse_setting(Some("")), Ok(FlowSetting::Auto));
}

#[test]
fn the_setting_accepts_exactly_the_three_documented_values() {
    assert_eq!(parse_setting(Some("auto")), Ok(FlowSetting::Auto));
    assert_eq!(parse_setting(Some("loopback")), Ok(FlowSetting::Loopback));
    assert_eq!(parse_setting(Some("device")), Ok(FlowSetting::Device));
}

#[test]
fn an_unknown_setting_fails_closed_without_echoing_the_value() {
    for raw in [
        "Device",
        " device",
        "device ",
        "browser",
        "none",
        "1",
        "auto\n",
        "loopback;device",
    ] {
        let refused = parse_setting(Some(raw));
        assert_eq!(
            refused,
            Err(String::from(INVALID_SETTING)),
            "accepted {raw:?}"
        );
    }
    assert!(!INVALID_SETTING.contains("Device"));
}

#[test]
fn an_ssh_session_is_detected_from_either_variable() {
    let connection = Surroundings::from_lookup(
        lookup(&[("SSH_CONNECTION", "10.0.0.1 22 10.0.0.2 22")]),
        true,
        true,
    );
    assert!(connection.ssh);
    let tty = Surroundings::from_lookup(lookup(&[("SSH_TTY", "/dev/pts/1")]), true, true);
    assert!(tty.ssh);
    let blank = Surroundings::from_lookup(lookup(&[("SSH_TTY", "")]), true, true);
    assert!(!blank.ssh);
    let local = Surroundings::from_lookup(lookup(&[]), true, true);
    assert!(!local.ssh);
}

#[test]
fn a_unix_session_without_x11_or_wayland_has_no_display() {
    let headless = Surroundings::from_lookup(lookup(&[]), false, true);
    assert!(!headless.display);
    let x11 = Surroundings::from_lookup(lookup(&[("DISPLAY", ":0")]), false, true);
    assert!(x11.display);
    let wayland =
        Surroundings::from_lookup(lookup(&[("WAYLAND_DISPLAY", "wayland-0")]), false, true);
    assert!(wayland.display);
    let desktop = Surroundings::from_lookup(lookup(&[]), true, true);
    assert!(desktop.display);
}

#[test]
fn the_browser_opener_is_reported_as_found() {
    assert!(Surroundings::from_lookup(lookup(&[]), true, true).browser_opener);
    assert!(!Surroundings::from_lookup(lookup(&[]), true, false).browser_opener);
}

#[test]
fn auto_uses_the_device_code_over_ssh() {
    let ssh = Surroundings { ssh: true, ..LOCAL };
    assert_eq!(
        device_before_binding(FlowSetting::Auto, ssh),
        Some(DeviceReason::Ssh)
    );
}

#[test]
fn auto_uses_the_device_code_without_a_display_or_browser_opener() {
    let headless = Surroundings {
        display: false,
        ..LOCAL
    };
    assert_eq!(
        device_before_binding(FlowSetting::Auto, headless),
        Some(DeviceReason::NoBrowser)
    );
    let no_opener = Surroundings {
        browser_opener: false,
        ..LOCAL
    };
    assert_eq!(
        device_before_binding(FlowSetting::Auto, no_opener),
        Some(DeviceReason::NoBrowser)
    );
}

#[test]
fn auto_tries_loopback_on_a_local_desktop() {
    assert_eq!(device_before_binding(FlowSetting::Auto, LOCAL), None);
    assert!(matches!(
        after_binding(FlowSetting::Auto, Ok::<_, String>(7)),
        Ok(Selected::Loopback(7))
    ));
}

#[test]
fn auto_falls_back_to_the_device_code_when_every_loopback_port_is_busy() {
    let busy: Result<u8, String> = Err(String::from("ports busy"));
    assert!(matches!(
        after_binding(FlowSetting::Auto, busy),
        Ok(Selected::Device(DeviceReason::PortsBusy))
    ));
}

#[test]
fn an_explicit_device_setting_always_uses_the_device_code() {
    assert_eq!(
        device_before_binding(FlowSetting::Device, LOCAL),
        Some(DeviceReason::Requested)
    );
    let ssh = Surroundings { ssh: true, ..LOCAL };
    assert_eq!(
        device_before_binding(FlowSetting::Device, ssh),
        Some(DeviceReason::Requested)
    );
}

#[test]
fn an_explicit_loopback_setting_never_falls_back() {
    let ssh = Surroundings {
        ssh: true,
        display: false,
        browser_opener: false,
    };
    assert_eq!(device_before_binding(FlowSetting::Loopback, ssh), None);
    let busy: Result<u8, String> = Err(String::from("ports busy"));
    assert!(
        matches!(after_binding(FlowSetting::Loopback, busy), Err(message) if message == "ports busy")
    );
}

#[test]
fn only_auto_falls_back_when_the_browser_cannot_be_launched() {
    assert!(falls_back_when_browser_fails(FlowSetting::Auto));
    assert!(!falls_back_when_browser_fails(FlowSetting::Loopback));
    assert!(!falls_back_when_browser_fails(FlowSetting::Device));
}

#[test]
fn every_device_reason_reads_as_a_sentence() {
    for reason in [
        DeviceReason::Requested,
        DeviceReason::Ssh,
        DeviceReason::NoBrowser,
        DeviceReason::PortsBusy,
        DeviceReason::BrowserFailed,
    ] {
        let text = reason.explanation();
        assert!(text.ends_with('.'), "{text}");
        assert!(!text.is_empty());
    }
}

#[test]
fn only_a_debug_build_reads_the_flow_variable() {
    let device = |name: &str| (name == FLOW_ENV).then(|| String::from("device"));
    assert_eq!(setting_from_lookup(true, device).as_deref(), Some("device"));
    assert_eq!(setting_from_lookup(false, device), None);
}

#[test]
fn the_build_decides_whether_the_flow_variable_is_read() {
    let _ = setting_from_env();
    assert_eq!(
        setting_from_lookup(cfg!(debug_assertions), |_| Some(String::from("device"))).is_some(),
        cfg!(debug_assertions)
    );
}
