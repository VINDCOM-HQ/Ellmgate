use std::io::IsTerminal;
use std::path::Path;

use ellmgate_client::api::enrollment::EnrollmentState;
use ellmgate_client::{Client, NotEnrolledReason, not_enrolled_report};

use super::{EXIT_FAILED, EXIT_OK, EXIT_USAGE, ask, print_value, report};

const TRUST_STORE_DIRECTORY: &str = "config-trust";
const CONSOLE_NOT_NOTIFIED: &str =
    "warning: the admin console could not be notified; ask IT to revoke this device.";
const UNENROL_PROMPT: &str =
    "Unenrol this device for your account? Its local trust and cached configuration are removed.";
const CLEAR_LEFTOVERS_PROMPT: &str =
    "This device is not enrolled for your account. Clear any enrolment data left on this device?";

pub(crate) fn reason_in(data_root: Option<&Path>) -> NotEnrolledReason {
    let set_aside = data_root.is_some_and(|root| {
        ellmgate_local_storage::recovery::was_recovered(&root.join(TRUST_STORE_DIRECTORY))
    });
    if set_aside {
        NotEnrolledReason::LocalTrustSetAside
    } else {
        NotEnrolledReason::NothingRecorded
    }
}

fn report_not_enrolled(data_root: Option<&Path>) -> i32 {
    for line in not_enrolled_report(reason_in(data_root)) {
        eprintln!("{line}");
    }
    EXIT_OK
}

fn confirmed(yes: bool, prompt: &str) -> Result<(), i32> {
    if yes {
        return Ok(());
    }
    if !std::io::stdin().is_terminal() {
        eprintln!("--yes is required when not attached to a terminal");
        return Err(EXIT_USAGE);
    }
    if !ask(prompt) {
        eprintln!("Not confirmed; nothing was changed.");
        return Err(EXIT_FAILED);
    }
    Ok(())
}

pub(super) async fn unenroll(client: &Client, yes: bool) -> i32 {
    let data_root = ellmgate_tui_core::user_storage::app_data_root();
    unenroll_in(client, yes, data_root.as_deref()).await
}

async fn unenroll_in(client: &Client, yes: bool, data_root: Option<&Path>) -> i32 {
    let already_unenrolled = match client.enrollment_status().await {
        Ok(status) => status.state == EnrollmentState::Unenrolled,
        Err(error) => return report(&error),
    };
    let prompt = if already_unenrolled {
        CLEAR_LEFTOVERS_PROMPT
    } else {
        UNENROL_PROMPT
    };
    if let Err(code) = confirmed(yes, prompt) {
        return code;
    }
    match client.enrollment_unenroll().await {
        Ok(_) if already_unenrolled => report_not_enrolled(data_root),
        Ok(change) => {
            print_value(&change.status, false);
            if change.console_notified == Some(false) {
                eprintln!("{CONSOLE_NOT_NOTIFIED}");
            }
            EXIT_OK
        }
        Err(error) => report(&error),
    }
}

#[cfg(test)]
#[path = "enrollment_unenroll_tests.rs"]
mod tests;
