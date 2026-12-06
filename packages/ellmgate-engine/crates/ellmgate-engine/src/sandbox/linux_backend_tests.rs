use super::*;

fn engine() -> Option<String> {
    Some(String::from("/usr/bin/ellmgate-engine"))
}

fn firejail() -> Option<String> {
    Some(String::from("/usr/bin/firejail"))
}

#[test]
fn a_usable_bubblewrap_is_always_chosen_first() {
    assert_eq!(decide(BwrapState::Usable, firejail, engine), Ok(None));
}

#[test]
fn bubblewrap_that_cannot_sandbox_falls_back_to_landlock_never_to_firejail() {
    let mut firejail_asked = false;
    let chosen = decide(
        BwrapState::Unusable(Cause::UsernsDisabled),
        || {
            firejail_asked = true;
            firejail()
        },
        engine,
    );
    assert_eq!(
        chosen,
        Ok(Some(Backend::Landlock(String::from(
            "/usr/bin/ellmgate-engine"
        ))))
    );
    assert!(!firejail_asked);
}

#[test]
fn without_bubblewrap_or_landlock_the_cause_is_refused() {
    for cause in [
        Cause::UsernsDisabled,
        Cause::UsernsCloneDisabled,
        Cause::UsernsApparmorRestricted,
        Cause::BwrapPrivileged,
        Cause::ProbeFailed,
    ] {
        assert_eq!(
            decide(BwrapState::Unusable(cause), firejail, || None),
            Err(cause)
        );
    }
    assert_eq!(
        decide(BwrapState::Missing, || None, || None),
        Err(Cause::BwrapMissing)
    );
}

#[test]
fn a_host_without_bubblewrap_keeps_firejail_then_landlock() {
    assert_eq!(
        decide(BwrapState::Missing, firejail, engine),
        Ok(Some(Backend::Firejail(String::from("/usr/bin/firejail"))))
    );
    assert_eq!(
        decide(BwrapState::Missing, || None, engine),
        Ok(Some(Backend::Landlock(String::from(
            "/usr/bin/ellmgate-engine"
        ))))
    );
}

#[test]
fn the_refusal_names_the_code_the_cause_and_the_host_setting_but_no_command() {
    let message = refusal(Cause::UsernsDisabled);
    assert!(message.starts_with("linux_sandbox_unavailable: userns_disabled: "));
    assert!(message.contains("user.max_user_namespaces"));
    assert!(message.contains("administrator"));
    assert!(!message.contains("sysctl"));
}

#[test]
fn only_a_bubblewrap_setup_error_forces_a_new_probe() {
    assert!(bwrap_setup_failed(
        "bwrap: setting up uid map: Permission denied\n",
        Some(1)
    ));
    assert!(!bwrap_setup_failed("bwrap: something\n", Some(2)));
    assert!(!bwrap_setup_failed("make: *** Error 1\n", Some(1)));
    assert!(!bwrap_setup_failed("", None));
}

#[test]
fn a_cause_is_reported_once_per_process() {
    static SEEN: OnceLock<Mutex<HashSet<Cause>>> = OnceLock::new();
    assert!(first_time(&SEEN, Cause::ProbeFailed));
    assert!(!first_time(&SEEN, Cause::ProbeFailed));
    assert!(first_time(&SEEN, Cause::BwrapMissing));
}

#[cfg(not(target_os = "linux"))]
#[test]
fn landlock_is_never_offered_off_linux() {
    assert_eq!(landlock_abi(), -1);
    assert_eq!(landlock_usable(), None);
}
