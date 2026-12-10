use ellmgate_client::api::enrollment::{EnrollmentState, EnrollmentStatus};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BuildKind {
    Development,
    Release,
}

impl BuildKind {
    pub(crate) fn current() -> Self {
        if cfg!(debug_assertions) {
            Self::Development
        } else {
            Self::Release
        }
    }

    fn command(self) -> &'static str {
        match self {
            Self::Development => "bun run --cwd packages/ellmgate-tui dev --",
            Self::Release => "ellmgate-tui",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Cause {
    NoConsole,
    NotEnrolled {
        console: String,
    },
    OtherConsole {
        enrolled_with: Option<String>,
        confirmed: bool,
    },
    EnrolledElsewhere {
        in_use: Option<String>,
    },
    ConsoleAddressMismatch {
        console: Option<String>,
    },
    TrustSetAside {
        console: Option<String>,
    },
    PolicyInvalid,
    EnrolmentUnavailable,
    Revoked {
        console: Option<String>,
    },
    Unreachable {
        console: Option<String>,
    },
    Unusable,
    Engine,
}

const NOT_ENROLLED_CODES: [&str; 2] = ["enrolled_device_required", "console_not_configured"];
const OTHER_CONSOLE_CODES: [&str; 2] = ["deployment_mismatch", "fingerprint_mismatch"];
const ENROLLED_ELSEWHERE_CODE: &str = "enrolled_console_mismatch";
const CONSOLE_ADDRESS_CODE: &str = "console_mismatch";
const TRUST_SET_ASIDE_CODE: &str = "trust_store_set_aside";
const POLICY_INVALID_CODE: &str = "machine_policy_invalid";
const ENROLMENT_UNAVAILABLE_CODE: &str = "enrollment_state_unavailable";
const NAMED_CONSOLE_CODES: [&str; 3] = [
    ENROLLED_ELSEWHERE_CODE,
    CONSOLE_ADDRESS_CODE,
    TRUST_SET_ASIDE_CODE,
];
const UNVERIFIED_CODE: &str = "sign_in_settings_unverified";
const REVOKED_CODE: &str = "enrollment_revoked";
const UNUSABLE_CODES: [&str; 3] = [
    "console_misconfigured",
    "console_response_too_large",
    "console_invalid_response",
];

pub(crate) fn needs_enrolment_status(code: Option<&str>) -> bool {
    code.is_some_and(|code| {
        NOT_ENROLLED_CODES.contains(&code)
            || OTHER_CONSOLE_CODES.contains(&code)
            || NAMED_CONSOLE_CODES.contains(&code)
            || code == UNVERIFIED_CODE
            || code == REVOKED_CODE
    })
}

fn console_of(status: &EnrollmentStatus) -> Option<String> {
    status
        .console_url
        .clone()
        .or_else(|| status.console_host.clone())
}

fn from_state(status: &EnrollmentStatus, unverified: bool) -> Option<Cause> {
    match status.state {
        EnrollmentState::Mismatch => Some(Cause::OtherConsole {
            enrolled_with: console_of(status),
            confirmed: true,
        }),
        EnrollmentState::Revoked => Some(Cause::Revoked {
            console: console_of(status),
        }),
        EnrollmentState::Enrolled => Some(Cause::OtherConsole {
            enrolled_with: console_of(status),
            confirmed: false,
        }),
        _ if unverified => Some(Cause::OtherConsole {
            enrolled_with: console_of(status),
            confirmed: false,
        }),
        _ => None,
    }
}

pub(crate) fn cause(code: Option<&str>, enrolment: Option<&EnrollmentStatus>) -> Cause {
    let Some(code) = code else {
        return Cause::Engine;
    };
    let console = enrolment.and_then(console_of);
    if code == "console_unavailable" {
        return Cause::Unreachable { console };
    }
    if UNUSABLE_CODES.contains(&code) {
        return Cause::Unusable;
    }
    if code == REVOKED_CODE {
        return Cause::Revoked { console };
    }
    match code {
        ENROLLED_ELSEWHERE_CODE => return Cause::EnrolledElsewhere { in_use: console },
        CONSOLE_ADDRESS_CODE => return Cause::ConsoleAddressMismatch { console },
        TRUST_SET_ASIDE_CODE => return Cause::TrustSetAside { console },
        POLICY_INVALID_CODE => return Cause::PolicyInvalid,
        ENROLMENT_UNAVAILABLE_CODE => return Cause::EnrolmentUnavailable,
        _ => {}
    }
    if OTHER_CONSOLE_CODES.contains(&code) {
        return Cause::OtherConsole {
            enrolled_with: console,
            confirmed: true,
        };
    }
    let unverified = code == UNVERIFIED_CODE;
    if !unverified && !NOT_ENROLLED_CODES.contains(&code) {
        return Cause::Engine;
    }
    if let Some(found) = enrolment.and_then(|status| from_state(status, unverified)) {
        return found;
    }
    match console {
        _ if unverified => Cause::OtherConsole {
            enrolled_with: None,
            confirmed: false,
        },
        Some(console) => Cause::NotEnrolled { console },
        None => Cause::NoConsole,
    }
}

const ADMINISTRATOR_ENROLS: &str =
    "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.";
const ADMINISTRATOR_MOVES: &str = "Only your IT administrator can move this device to a different admin console. Ask them to unenrol it and enrol it with the admin console you need.";

fn enrol_line(build: BuildKind, console: &str) -> String {
    format!(
        "From an administrator shell, enrol this device: {} enroll {console} --token-stdin",
        build.command()
    )
}

fn no_console(build: BuildKind) -> String {
    match build {
        BuildKind::Development => [
            "No admin console is configured for this development build, so Ellmgate cannot start.",
            "To run against a local admin console:",
            "  1. Start it: cd packages/admin-console && bun run dev (see DEVELOPMENT.md, \"Running the Admin Console\").",
            "  2. Set ELLMGATE_ADMIN_CONSOLE_URL=http://127.0.0.1:5000 in packages/ellmgate-tui/.env (copy packages/ellmgate-tui/.env.example).",
            "  3. Create an enrolment token in the admin console.",
            &format!("  4. {}", enrol_line(build, "http://127.0.0.1:5000")),
        ]
        .join("
"),
        BuildKind::Release => [
            "This device is not enrolled with an admin console, so Ellmgate cannot start.",
            ADMINISTRATOR_ENROLS,
        ]
        .join("
"),
    }
}

fn not_enrolled(build: BuildKind, console: &str) -> String {
    let title = format!(
        "This device is not enrolled with the admin console at {console}, so Ellmgate cannot start."
    );
    match build {
        BuildKind::Development => [
            title.as_str(),
            "Create an enrolment token in that admin console.",
            &enrol_line(build, console),
        ]
        .join("
"),
        BuildKind::Release => [
            title,
            format!(
                "Enrolment needs administrator rights. Ask your IT administrator to enrol this device with the admin console at {console}."
            ),
        ]
        .join("
"),
    }
}

fn other_console_summary(enrolled_with: Option<&str>, confirmed: bool) -> String {
    let named = enrolled_with
        .map(|console| format!(" ({console})"))
        .unwrap_or_default();
    if confirmed {
        return format!(
            "This device is enrolled with a different admin console{named} from the one Ellmgate is using now, so its signed settings are refused."
        );
    }
    format!(
        "The admin console's sign-in settings do not match this device's enrolment{named}. This usually means the device is enrolled with a different admin console, or the admin console was reset or replaced."
    )
}

fn move_steps(build: BuildKind, first: String) -> Vec<String> {
    vec![
        first,
        format!(
            "Check the current enrolment: {} enrollment status",
            build.command()
        ),
        String::from(ADMINISTRATOR_MOVES),
    ]
}

fn other_console(build: BuildKind, enrolled_with: Option<&str>, confirmed: bool) -> String {
    let mut lines = move_steps(build, other_console_summary(enrolled_with, confirmed));
    if build == BuildKind::Development {
        lines.push(String::from(
            "Also check ELLMGATE_ADMIN_CONSOLE_URL in packages/ellmgate-tui/.env points at that admin console.",
        ));
    }
    lines.join(
        "
",
    )
}

fn named(console: Option<&str>, prefix: &str) -> String {
    console
        .map(|console| format!("{prefix}{console}"))
        .unwrap_or_default()
}

fn enrolled_elsewhere(build: BuildKind, in_use: Option<&str>) -> String {
    let first = format!(
        "This device is enrolled with a different admin console from the one Ellmgate is set to use now{}, so Ellmgate cannot start.",
        named(in_use, " at ")
    );
    move_steps(build, first).join(
        "
",
    )
}

fn console_address_mismatch(build: BuildKind, console: Option<&str>) -> String {
    let first = format!(
        "The admin console{} signed sign-in settings that name a different admin console address, so Ellmgate cannot start.",
        named(console, " at ")
    );
    let next = match build {
        BuildKind::Development => {
            "The admin console's public address setting does not match the address this device uses. Set the admin console's public address to that address; enrolling this device again does not help."
        }
        BuildKind::Release => {
            "The admin console's public address setting does not match the address this device uses. Ask IT to correct it; enrolling this device again does not help."
        }
    };
    [first.as_str(), next].join(
        "
",
    )
}

fn trust_set_aside(build: BuildKind, console: Option<&str>) -> String {
    let first = format!(
        "This device's local trust data could not be opened and was set aside, so Ellmgate no longer trusts the admin console{} and cannot start.",
        named(console, " at ")
    );
    let next = match build {
        BuildKind::Development => enrol_line(build, console.unwrap_or("<console-url>")),
        BuildKind::Release => String::from(
            "Ask your IT administrator to enrol this device with the admin console again.",
        ),
    };
    [first, next].join(
        "
",
    )
}

fn revoked(build: BuildKind, console: Option<&str>) -> String {
    let named = console
        .map(|console| format!(" ({console})"))
        .unwrap_or_default();
    let first = format!("This device's enrolment{named} was revoked, so Ellmgate cannot start.");
    match build {
        BuildKind::Development => [
            first,
            String::from("Create a new enrolment token in the admin console."),
            enrol_line(build, console.unwrap_or("<console-url>")),
        ]
        .join(
            "
",
        ),
        BuildKind::Release => [
            first,
            String::from("Ask your IT administrator to enrol this device again."),
        ]
        .join(
            "
",
        ),
    }
}

fn unreachable(build: BuildKind, console: Option<&str>) -> String {
    let first = match console {
        Some(console) => {
            format!(
                "The admin console at {console} could not be reached, so Ellmgate cannot start."
            )
        }
        None => String::from("The admin console could not be reached, so Ellmgate cannot start."),
    };
    let next = match build {
        BuildKind::Development => {
            "Check that it is running (cd packages/admin-console && bun run dev) and that ELLMGATE_ADMIN_CONSOLE_URL in packages/ellmgate-tui/.env points at it."
        }
        BuildKind::Release => {
            "Check your network connection, or ask IT whether the admin console is available."
        }
    };
    [first.as_str(), next].join("\n")
}

pub(crate) fn message(cause: &Cause, build: BuildKind) -> String {
    match cause {
        Cause::NoConsole => no_console(build),
        Cause::NotEnrolled { console } => not_enrolled(build, console),
        Cause::OtherConsole {
            enrolled_with,
            confirmed,
        } => other_console(build, enrolled_with.as_deref(), *confirmed),
        Cause::EnrolledElsewhere { in_use } => enrolled_elsewhere(build, in_use.as_deref()),
        Cause::ConsoleAddressMismatch { console } => {
            console_address_mismatch(build, console.as_deref())
        }
        Cause::TrustSetAside { console } => trust_set_aside(build, console.as_deref()),
        Cause::PolicyInvalid => String::from(
            "The machine enrolment policy on this device cannot be used, so Ellmgate cannot start. Ask IT to repair it.",
        ),
        Cause::EnrolmentUnavailable => String::from(
            "Ellmgate could not read this device's enrolment, so it cannot start. Unlock the operating-system credential store if it is locked, then start Ellmgate again.",
        ),
        Cause::Revoked { console } => revoked(build, console.as_deref()),
        Cause::Unreachable { console } => unreachable(build, console.as_deref()),
        Cause::Unusable => String::from(
            "The admin console's sign-in settings cannot be used on this device, so Ellmgate cannot start. Ask IT.",
        ),
        Cause::Engine => String::from(
            "The local Ellmgate engine could not provide the sign-in settings. Restart Ellmgate.",
        ),
    }
}

pub(crate) fn exit_report(reason: &str, log_dir: Option<&std::path::Path>) -> String {
    match log_dir {
        Some(dir) => format!(
            "Ellmgate exited: {reason}\nThe full log is in {}",
            dir.display()
        ),
        None => format!("Ellmgate exited: {reason}"),
    }
}

#[cfg(test)]
#[path = "startup_guidance_tests.rs"]
mod tests;
