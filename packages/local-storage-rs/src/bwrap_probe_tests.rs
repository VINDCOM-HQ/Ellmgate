use super::*;

fn host(settings: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let owned: Vec<(String, String)> = settings
        .iter()
        .map(|(path, value)| ((*path).to_string(), (*value).to_string()))
        .collect();
    move |path: &str| {
        owned
            .iter()
            .find(|(candidate, _)| candidate == path)
            .map(|(_, value)| value.clone())
    }
}

#[test]
fn the_probe_is_the_minimal_sandbox_from_the_contract() {
    assert_eq!(
        PROBE_ARGS.join(" "),
        "--die-with-parent --unshare-pid --unshare-ipc --unshare-uts --ro-bind / / --proc /proc --dev /dev -- /bin/true"
    );
    assert!(!PROBE_ARGS.contains(&"--unshare-user"));
    assert_eq!(PROBE_TIMEOUT, Duration::from_secs(10));
}

#[test]
fn the_probe_runs_with_only_a_fixed_path_and_no_input() {
    let command = probe_command(Path::new("/usr/bin/bwrap"));
    let variables: Vec<(String, Option<String>)> = command
        .get_envs()
        .map(|(key, value)| {
            (
                key.to_string_lossy().into_owned(),
                value.map(|value| value.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert_eq!(
        variables,
        vec![(String::from("PATH"), Some(String::from(PROBE_PATH)))]
    );
    let args: Vec<String> = command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert_eq!(args, PROBE_ARGS.map(String::from).to_vec());
}

#[test]
fn each_host_setting_maps_to_its_cause() {
    assert_eq!(
        diagnose(&host(&[(MAX_USER_NAMESPACES, "0\n")])),
        Cause::UsernsDisabled
    );
    assert_eq!(
        diagnose(&host(&[
            (MAX_USER_NAMESPACES, "31738\n"),
            (UNPRIVILEGED_USERNS_CLONE, "0\n")
        ])),
        Cause::UsernsCloneDisabled
    );
    assert_eq!(
        diagnose(&host(&[
            (APPARMOR_RESTRICT_USERNS, "1\n"),
            (OWN_APPARMOR_LABEL, "unconfined\n")
        ])),
        Cause::UsernsApparmorRestricted
    );
    assert_eq!(
        diagnose(&host(&[
            (APPARMOR_RESTRICT_USERNS, "1\n"),
            (OWN_APPARMOR_LABEL, "ellmgate-engine (unconfined)\n")
        ])),
        Cause::ProbeFailed
    );
    assert_eq!(diagnose(&host(&[])), Cause::ProbeFailed);
}

#[test]
fn setuid_or_setgid_bubblewrap_is_privileged() {
    assert!(is_privileged_mode(0o104755));
    assert!(is_privileged_mode(0o102755));
    assert!(!is_privileged_mode(0o100755));
}

#[test]
fn a_missing_bubblewrap_is_its_own_cause() {
    assert_eq!(assess(None), Err(Cause::BwrapMissing));
}

#[test]
fn causes_have_stable_codes_and_audit_reasons_that_fit_the_catalogue() {
    let codes: Vec<&str> = Cause::ALL.iter().map(|cause| cause.code()).collect();
    assert_eq!(
        codes,
        [
            "userns_disabled",
            "userns_clone_disabled",
            "userns_apparmor_restricted",
            "bwrap_missing",
            "bwrap_privileged",
            "probe_failed"
        ]
    );
    for cause in Cause::ALL {
        for prefix in [UNAVAILABLE, "webview_sandbox_unavailable"] {
            let reason = cause.audit_reason(prefix);
            assert!(reason.len() <= 64, "{reason}");
            assert!(
                reason
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
            );
        }
        assert!(!cause.host_setting().contains("sysctl -w"));
    }
}

#[cfg(unix)]
#[test]
fn a_probe_that_cannot_start_is_a_failure() {
    assert!(!run_probe(Path::new("/nonexistent/ellmgate/bwrap")));
}

#[test]
fn any_bubblewrap_command_gets_the_probe_environment_and_its_own_arguments() {
    let command = bwrap_command(Path::new("/usr/bin/bwrap"), &["--unshare-all", "true"]);
    let variables: Vec<String> = command
        .get_envs()
        .map(|(key, _)| key.to_string_lossy().into_owned())
        .collect();
    assert_eq!(variables, vec![String::from("PATH")]);
    let args: Vec<String> = command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        args,
        vec![String::from("--unshare-all"), String::from("true")]
    );
    assert_eq!(command.get_program(), "/usr/bin/bwrap");
}
