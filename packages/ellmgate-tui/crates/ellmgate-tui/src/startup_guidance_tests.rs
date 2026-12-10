use ellmgate_client::api::enrollment::{EnrollmentState, EnrollmentStatus};

use super::*;

const CONSOLE: &str = "http://127.0.0.1:5000";

fn status(state: EnrollmentState, console: Option<&str>) -> EnrollmentStatus {
    EnrollmentStatus {
        state,
        console_host: None,
        console_url: console.map(str::to_string),
        deployment_fingerprint: None,
        enrollment_id: None,
        enrolled_at: None,
        source: None,
        kid: None,
        recovery_kid: None,
        user_key: None,
    }
}

fn all_causes() -> Vec<Cause> {
    vec![
        Cause::NoConsole,
        Cause::NotEnrolled {
            console: CONSOLE.to_string(),
        },
        Cause::OtherConsole {
            enrolled_with: Some(CONSOLE.to_string()),
            confirmed: true,
        },
        Cause::OtherConsole {
            enrolled_with: None,
            confirmed: false,
        },
        Cause::EnrolledElsewhere {
            in_use: Some(CONSOLE.to_string()),
        },
        Cause::ConsoleAddressMismatch {
            console: Some(CONSOLE.to_string()),
        },
        Cause::TrustSetAside {
            console: Some(CONSOLE.to_string()),
        },
        Cause::TrustSetAside { console: None },
        Cause::PolicyInvalid,
        Cause::EnrolmentUnavailable,
        Cause::Revoked { console: None },
        Cause::Unreachable {
            console: Some(CONSOLE.to_string()),
        },
        Cause::Unusable,
        Cause::Engine,
    ]
}

#[test]
fn a_device_with_no_console_at_all_is_told_how_to_configure_one() {
    let unenrolled = status(EnrollmentState::Unenrolled, None);
    assert_eq!(
        cause(Some("enrolled_device_required"), Some(&unenrolled)),
        Cause::NoConsole
    );
    assert_eq!(
        cause(Some("enrolled_device_required"), None),
        Cause::NoConsole
    );
    assert_eq!(
        cause(Some("console_not_configured"), None),
        Cause::NoConsole
    );
}

#[test]
fn a_configured_console_without_an_enrolment_asks_for_the_enrol_command() {
    let unenrolled = status(EnrollmentState::Unenrolled, Some(CONSOLE));
    assert_eq!(
        cause(Some("enrolled_device_required"), Some(&unenrolled)),
        Cause::NotEnrolled {
            console: CONSOLE.to_string()
        }
    );
    let text = message(
        &Cause::NotEnrolled {
            console: CONSOLE.to_string(),
        },
        BuildKind::Release,
    );
    assert!(
        text.contains(
            "Ask your IT administrator to enrol this device with the admin console at http://127.0.0.1:5000."
        ),
        "{text}"
    );
    assert!(!text.contains("ellmgate-tui enroll"), "{text}");
}

#[test]
fn an_enrolment_with_another_console_names_it_and_sends_the_move_to_it() {
    let mismatch = status(EnrollmentState::Mismatch, Some("https://old.example"));
    let found = cause(Some("enrolled_device_required"), Some(&mismatch));
    assert_eq!(
        found,
        Cause::OtherConsole {
            enrolled_with: Some("https://old.example".to_string()),
            confirmed: true
        }
    );
    for build in [BuildKind::Development, BuildKind::Release] {
        let text = message(&found, build);
        assert!(text.contains("enrolled with a different admin console (https://old.example)"));
        assert!(text.contains("enrollment status"), "{text}");
        assert!(
            text.contains("Only your IT administrator can move this device"),
            "{text}"
        );
        assert!(!text.contains("unenroll"), "{text}");
        assert!(!text.contains(" enroll "), "{text}");
    }
}

#[test]
fn settings_that_fail_verification_point_to_a_replaced_or_different_console() {
    let enrolled = status(EnrollmentState::Enrolled, Some(CONSOLE));
    let found = cause(Some("sign_in_settings_unverified"), Some(&enrolled));
    assert_eq!(
        found,
        Cause::OtherConsole {
            enrolled_with: Some(CONSOLE.to_string()),
            confirmed: false
        }
    );
    assert!(message(&found, BuildKind::Release).contains("reset or replaced"));
    for code in ["deployment_mismatch", "fingerprint_mismatch"] {
        assert!(matches!(
            cause(Some(code), None),
            Cause::OtherConsole {
                confirmed: true,
                ..
            }
        ));
    }
}

#[test]
fn a_revoked_enrolment_asks_for_a_new_token() {
    let revoked = status(EnrollmentState::Revoked, Some(CONSOLE));
    let found = cause(Some("enrolled_device_required"), Some(&revoked));
    assert_eq!(
        found,
        Cause::Revoked {
            console: Some(CONSOLE.to_string())
        }
    );
    assert_eq!(
        cause(Some("enrollment_revoked"), None),
        Cause::Revoked { console: None }
    );
    let text = message(&found, BuildKind::Release);
    assert!(text.contains("was revoked"), "{text}");
    assert!(
        text.contains("Ask your IT administrator to enrol this device again."),
        "{text}"
    );
    assert!(!text.contains("unenroll"), "{text}");
}

#[test]
fn an_unreachable_console_is_named() {
    let enrolled = status(EnrollmentState::Enrolled, Some(CONSOLE));
    let found = cause(Some("console_unavailable"), Some(&enrolled));
    assert_eq!(
        found,
        Cause::Unreachable {
            console: Some(CONSOLE.to_string())
        }
    );
    assert!(
        message(&found, BuildKind::Release)
            .contains("at http://127.0.0.1:5000 could not be reached")
    );
}

#[test]
fn other_refusals_keep_the_engine_and_console_messages() {
    assert_eq!(cause(None, None), Cause::Engine);
    assert_eq!(cause(Some("internal_error"), None), Cause::Engine);
    for code in ["console_misconfigured", "console_response_too_large"] {
        assert_eq!(cause(Some(code), None), Cause::Unusable);
    }
}

#[test]
fn only_enrolment_refusals_need_the_enrolment_status() {
    for code in [
        "enrolled_device_required",
        "console_not_configured",
        "console_mismatch",
        "enrolled_console_mismatch",
        "trust_store_set_aside",
        "sign_in_settings_unverified",
        "enrollment_revoked",
    ] {
        assert!(needs_enrolment_status(Some(code)), "{code}");
    }
    assert!(!needs_enrolment_status(Some("console_unavailable")));
    assert!(!needs_enrolment_status(Some("machine_policy_invalid")));
    assert!(!needs_enrolment_status(Some(
        "enrollment_state_unavailable"
    )));
    assert!(!needs_enrolment_status(None));
}

#[test]
fn development_guidance_explains_the_env_file_and_a_local_console() {
    let text = message(&Cause::NoConsole, BuildKind::Development);
    assert!(
        text.contains("ELLMGATE_ADMIN_CONSOLE_URL=http://127.0.0.1:5000"),
        "{text}"
    );
    assert!(
        text.contains("packages/ellmgate-tui/.env.example"),
        "{text}"
    );
    assert!(
        text.contains("cd packages/admin-console && bun run dev"),
        "{text}"
    );
    assert!(
        text.contains(
            "From an administrator shell, enrol this device: bun run --cwd packages/ellmgate-tui dev -- enroll http://127.0.0.1:5000 --token-stdin"
        ),
        "{text}"
    );
}

#[test]
fn release_guidance_never_tells_a_person_to_enrol_or_unenrol_the_device() {
    for found in all_causes() {
        let text = message(&found, BuildKind::Release);
        assert!(!text.contains("ellmgate-tui enroll "), "{found:?}: {text}");
        assert!(!text.contains("unenroll"), "{found:?}: {text}");
    }
    assert!(message(&Cause::NoConsole, BuildKind::Release).contains(
        "Enrolment needs administrator rights. Ask your IT administrator to enrol this device."
    ));
}

#[test]
fn release_guidance_never_mentions_development_files_or_tools() {
    for found in all_causes() {
        let text = message(&found, BuildKind::Release);
        for development_only in [".env", "bun ", "packages/", "DEVELOPMENT.md"] {
            assert!(!text.contains(development_only), "{found:?}: {text}");
        }
    }
}

#[test]
fn every_message_is_specific_and_never_points_only_at_the_log() {
    for build in [BuildKind::Development, BuildKind::Release] {
        for found in all_causes() {
            let text = message(&found, build);
            assert!(!text.trim().is_empty());
            assert!(!text.contains("see the log"), "{text}");
        }
    }
}

#[test]
fn the_exit_report_keeps_the_log_folder_when_there_is_one() {
    let report = exit_report(
        "No admin console is configured.",
        Some(std::path::Path::new("/dev/logs")),
    );
    assert!(report.starts_with("Ellmgate exited: No admin console is configured."));
    assert!(report.ends_with("The full log is in /dev/logs"), "{report}");
    assert_eq!(exit_report("x", None), "Ellmgate exited: x");
}

#[test]
fn an_enrolment_that_does_not_cover_the_console_in_use_is_not_called_unenrolled() {
    let enrolled = status(EnrollmentState::Enrolled, Some("https://internal.example"));
    let found = cause(Some("enrolled_device_required"), Some(&enrolled));
    assert_eq!(
        found,
        Cause::OtherConsole {
            enrolled_with: Some("https://internal.example".to_string()),
            confirmed: false
        }
    );
    let text = message(&found, BuildKind::Development);
    assert!(text.contains("(https://internal.example)"), "{text}");
    assert!(
        text.contains("Only your IT administrator can move this device"),
        "{text}"
    );
    assert!(text.contains("ELLMGATE_ADMIN_CONSOLE_URL"), "{text}");
}

#[test]
fn an_enrolment_with_another_console_than_the_one_in_use_gives_the_move_steps() {
    let mismatch = status(EnrollmentState::Mismatch, Some(CONSOLE));
    let found = cause(Some("enrolled_console_mismatch"), Some(&mismatch));
    assert_eq!(
        found,
        Cause::EnrolledElsewhere {
            in_use: Some(CONSOLE.to_string())
        }
    );
    for build in [BuildKind::Development, BuildKind::Release] {
        let text = message(&found, build);
        assert!(
            text.contains("set to use now at http://127.0.0.1:5000"),
            "{text}"
        );
        assert!(
            text.contains("Only your IT administrator can move this device"),
            "{text}"
        );
        assert!(!text.contains("unenroll"), "{text}");
    }
}

#[test]
fn settings_naming_another_console_address_never_advise_enrolling_again() {
    let enrolled = status(EnrollmentState::Enrolled, Some(CONSOLE));
    let found = cause(Some("console_mismatch"), Some(&enrolled));
    assert_eq!(
        found,
        Cause::ConsoleAddressMismatch {
            console: Some(CONSOLE.to_string())
        }
    );
    for build in [BuildKind::Development, BuildKind::Release] {
        let text = message(&found, build);
        assert!(text.contains("public address"), "{text}");
        assert!(text.contains("does not help"), "{text}");
        assert!(!text.contains(" enroll "), "{text}");
        assert!(!text.contains("unenroll"), "{text}");
    }
}

#[test]
fn a_set_aside_trust_store_asks_to_enrol_with_the_console_in_use() {
    let unenrolled = status(EnrollmentState::Unenrolled, Some(CONSOLE));
    let found = cause(Some("trust_store_set_aside"), Some(&unenrolled));
    assert_eq!(
        found,
        Cause::TrustSetAside {
            console: Some(CONSOLE.to_string())
        }
    );
    let text = message(&found, BuildKind::Release);
    assert!(text.contains("was set aside"), "{text}");
    assert!(!text.contains("not enrolled"), "{text}");
    assert!(
        text.contains(
            "Ask your IT administrator to enrol this device with the admin console again."
        ),
        "{text}"
    );
    assert!(
        message(
            &Cause::TrustSetAside { console: None },
            BuildKind::Development
        )
        .contains("enroll <console-url> --token-stdin")
    );
}

#[test]
fn an_unusable_policy_or_unreadable_enrolment_is_explained_without_enrol_advice() {
    assert_eq!(
        cause(Some("machine_policy_invalid"), None),
        Cause::PolicyInvalid
    );
    assert_eq!(
        cause(Some("enrollment_state_unavailable"), None),
        Cause::EnrolmentUnavailable
    );
    for found in [Cause::PolicyInvalid, Cause::EnrolmentUnavailable] {
        for build in [BuildKind::Development, BuildKind::Release] {
            let text = message(&found, build);
            assert!(!text.contains("enroll"), "{text}");
        }
    }
    assert!(message(&Cause::PolicyInvalid, BuildKind::Release).contains("Ask IT"));
    assert!(message(&Cause::EnrolmentUnavailable, BuildKind::Release).contains("credential store"));
}
