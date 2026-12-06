use super::*;
use std::collections::HashMap;

fn environment(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = pairs
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect();
    move |key| map.get(key).cloned()
}

#[test]
fn an_empty_exclusion_list_gains_every_loopback_host() {
    assert_eq!(
        proxy_exclusions_with_loopback(""),
        "127.0.0.1,localhost,::1"
    );
}

#[test]
fn existing_exclusions_are_kept_and_loopback_hosts_are_not_repeated() {
    assert_eq!(
        proxy_exclusions_with_loopback(" corp.example , LOCALHOST,, "),
        "corp.example,LOCALHOST,127.0.0.1,::1"
    );
}

#[test]
fn an_x11_session_needs_no_display_overrides() {
    let plan = plan_display_backend(environment(&[("DISPLAY", ":0")]));
    assert!(plan.defaults.is_empty());
    assert!(plan.notice.is_none());
}

#[test]
fn wayland_with_xwayland_falls_back_to_x11() {
    let plan = plan_display_backend(environment(&[
        ("XDG_SESSION_TYPE", "Wayland"),
        ("DISPLAY", ":0"),
    ]));
    assert_eq!(
        plan.defaults,
        vec![
            ("WINIT_UNIX_BACKEND", "x11"),
            ("GDK_BACKEND", "x11"),
            ("WEBKIT_DISABLE_DMABUF_RENDERER", "1"),
        ]
    );
    assert!(plan.notice.is_some());
}

#[test]
fn wayland_without_x11_only_turns_off_dmabuf_rendering() {
    let plan = plan_display_backend(environment(&[("WAYLAND_DISPLAY", "wayland-0")]));
    assert_eq!(plan.defaults, vec![("WEBKIT_DISABLE_DMABUF_RENDERER", "1")]);
}

#[test]
fn the_wayland_opt_in_keeps_the_native_backend() {
    for value in ["1", "TRUE", "yes"] {
        let plan = plan_display_backend(environment(&[
            ("WAYLAND_DISPLAY", "wayland-0"),
            ("DISPLAY", ":0"),
            ("ELLMGATE_ALLOW_WAYLAND", value),
        ]));
        assert!(plan.defaults.is_empty());
        assert!(plan.notice.is_some());
    }
    let ignored = plan_display_backend(environment(&[
        ("WAYLAND_DISPLAY", "wayland-0"),
        ("DISPLAY", ":0"),
        ("ELLMGATE_ALLOW_WAYLAND", "0"),
    ]));
    assert_eq!(ignored.defaults.len(), 3);
}

#[test]
fn the_launch_environment_is_set_before_logging_or_any_other_thread_starts() {
    let main = include_str!("main.rs");
    let body = main.split("fn main() {").nth(1).unwrap_or_default();
    let first = body
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    assert_eq!(
        first,
        "let notices = ellmgate_desktop_core::prepare_launch_environment();"
    );
    let prepare = body
        .find("prepare_launch_environment()")
        .unwrap_or(usize::MAX);
    let logging = body.find("init_logging()").unwrap_or(0);
    assert!(prepare < logging);
}

#[test]
fn launch_notices_keep_their_level() {
    let notices = [
        LaunchNotice::Info(String::from("info")),
        LaunchNotice::Warning(String::from("warning")),
    ];
    assert_eq!(notices[0], LaunchNotice::Info(String::from("info")));
    assert_eq!(notices[1], LaunchNotice::Warning(String::from("warning")));
}
