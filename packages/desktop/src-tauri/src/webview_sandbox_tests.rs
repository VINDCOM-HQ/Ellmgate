use super::*;
use std::cell::Cell;
use std::collections::HashMap;

fn environment(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = pairs
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect();
    move |key| map.get(key).cloned()
}

fn markers(present: &'static [&'static str]) -> impl Fn(&str) -> bool {
    move |path| present.contains(&path)
}

#[test]
fn the_sandbox_is_always_forced_on() {
    let plan = plan_sandbox_environment(environment(&[]));
    assert_eq!(plan.force, ("WEBKIT_FORCE_SANDBOX", "1"));
    assert!(plan.cleared.is_empty());
}

#[test]
fn a_force_value_that_tries_to_switch_the_sandbox_off_is_replaced() {
    let plan = plan_sandbox_environment(environment(&[("WEBKIT_FORCE_SANDBOX", "0")]));
    assert_eq!(plan.force, ("WEBKIT_FORCE_SANDBOX", "1"));
}

#[test]
fn every_variable_that_makes_webkit_skip_bubblewrap_is_cleared() {
    let plan = plan_sandbox_environment(environment(&[
        ("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", "1"),
        ("SNAP", "/snap/code/1"),
        ("SNAP_NAME", "code"),
        ("SNAP_REVISION", "1"),
        ("HOME", "/home/user"),
    ]));
    assert_eq!(
        plan.cleared,
        vec![
            "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS",
            "SNAP",
            "SNAP_NAME",
            "SNAP_REVISION"
        ]
    );
}

#[test]
fn only_bypass_variables_that_are_set_are_cleared() {
    let plan = plan_sandbox_environment(environment(&[("SNAP_NAME", "code")]));
    assert_eq!(plan.cleared, vec!["SNAP_NAME"]);
}

#[test]
fn flatpak_is_refused_without_probing_bubblewrap() {
    let probed = Cell::new(false);
    let bypass = host_bypass(markers(&[FLATPAK_MARKER, CONTAINER_MARKER]), || {
        probed.set(true);
        true
    });
    assert_eq!(bypass, Some(Bypass::Flatpak));
    assert!(!probed.get());
}

#[test]
fn a_container_where_bubblewrap_fails_is_refused() {
    assert_eq!(
        host_bypass(markers(&[CONTAINER_MARKER]), || false),
        Some(Bypass::UnsupportedContainer)
    );
}

#[test]
fn a_container_where_bubblewrap_works_is_allowed() {
    assert_eq!(host_bypass(markers(&[CONTAINER_MARKER]), || true), None);
}

#[test]
fn a_plain_host_runs_no_container_probe() {
    let probed = Cell::new(false);
    let bypass = host_bypass(markers(&[]), || {
        probed.set(true);
        false
    });
    assert_eq!(bypass, None);
    assert!(!probed.get());
}

#[test]
fn the_container_probe_is_the_test_webkit_runs() {
    let command = container_probe_command(Path::new("/usr/bin/bwrap"));
    assert_eq!(command.get_program(), "/usr/bin/bwrap");
    let args: Vec<String> = command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        args,
        [
            "--ro-bind",
            "/",
            "/",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--unshare-all",
            "true"
        ]
        .map(String::from)
        .to_vec()
    );
    let variables: Vec<String> = command
        .get_envs()
        .map(|(key, _)| key.to_string_lossy().into_owned())
        .collect();
    assert_eq!(variables, vec![String::from("PATH")]);
}

#[test]
fn bypass_codes_are_stable_and_fit_the_audit_catalogue() {
    assert_eq!(
        Bypass::ALL.map(Bypass::code),
        ["flatpak", "container_unsupported", "not_enforced"]
    );
    for bypass in Bypass::ALL {
        let reason = format!("webview_sandbox_unavailable_{}", bypass.code());
        assert!(reason.len() <= 64, "{reason}");
        assert!(
            ellmgate_engine_api::client_audit::ClientAuditReason::parse(&reason).is_ok(),
            "{reason}"
        );
        assert!(!bypass.host_setting().contains("sysctl"));
        assert!(!bypass.advice().is_empty());
    }
}

#[test]
fn an_unenforced_sandbox_names_the_webkitgtk_floor() {
    assert!(Bypass::NotEnforced.host_setting().contains("2.46"));
}
