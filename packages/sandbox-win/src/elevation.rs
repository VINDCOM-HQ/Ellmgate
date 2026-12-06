use crate::maintenance::Maintenance;

pub const EXIT_NEEDS_ELEVATION: i32 = 5;

pub fn elevated_verb(command: &Maintenance) -> Option<&'static str> {
    match command {
        Maintenance::InstallFirewall => Some("install-firewall"),
        Maintenance::UninstallFirewall => Some("uninstall-firewall"),
        Maintenance::InstallAccount => Some("install-account"),
        Maintenance::UninstallAccount => Some("uninstall-account"),
        _ => None,
    }
}

pub fn refusal(verb: &str) -> String {
    format!(
        "ellmgate-sandbox: {verb} needs elevation and changed nothing. Run it from an elevated prompt as an administrator, or as SYSTEM (the Desktop installer, Intune, Configuration Manager or a Group Policy startup script)."
    )
}

pub fn refuse_unelevated(command: &Maintenance, elevated: impl FnOnce() -> bool) -> Option<i32> {
    let verb = elevated_verb(command)?;
    if elevated() {
        return None;
    }
    eprintln!("{}", refusal(verb));
    Some(EXIT_NEEDS_ELEVATION)
}

#[cfg(windows)]
pub fn process_is_elevated() -> bool {
    use crate::token::{open_process_token, token_record};
    use windows::Win32::Security::{TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};

    open_process_token(TOKEN_QUERY)
        .and_then(|token| token_record::<TOKEN_ELEVATION>(&token, TokenElevation))
        .is_ok_and(|elevation| elevation.TokenIsElevated != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maintenance::CleanupRequest;

    #[test]
    fn every_machine_wide_setup_command_needs_elevation() {
        for (command, verb) in [
            (Maintenance::InstallFirewall, "install-firewall"),
            (Maintenance::UninstallFirewall, "uninstall-firewall"),
            (Maintenance::InstallAccount, "install-account"),
            (Maintenance::UninstallAccount, "uninstall-account"),
        ] {
            assert_eq!(elevated_verb(&command), Some(verb));
            assert_eq!(
                refuse_unelevated(&command, || false),
                Some(EXIT_NEEDS_ELEVATION)
            );
            assert_eq!(refuse_unelevated(&command, || true), None);
        }
    }

    #[test]
    fn status_and_per_user_commands_run_for_any_user() {
        for command in [
            Maintenance::FirewallStatus,
            Maintenance::AccountStatus,
            Maintenance::GcLoopback,
            Maintenance::Cleanup(CleanupRequest {
                apply: true,
                keep: Vec::new(),
            }),
        ] {
            assert_eq!(elevated_verb(&command), None);
            assert_eq!(refuse_unelevated(&command, || false), None);
        }
    }

    #[test]
    fn the_refusal_names_the_command_and_how_to_run_it() {
        let message = refusal("install-account");
        assert!(message.contains("install-account needs elevation"));
        assert!(message.contains("changed nothing"));
        assert!(message.contains("as SYSTEM"));
        assert!(!message.contains('\n'));
    }

    #[test]
    fn the_needs_elevation_exit_code_is_distinct() {
        assert_ne!(EXIT_NEEDS_ELEVATION, 0);
        assert_ne!(EXIT_NEEDS_ELEVATION, 2);
        assert_ne!(EXIT_NEEDS_ELEVATION, 3);
        assert_ne!(
            EXIT_NEEDS_ELEVATION,
            crate::sandbox_account::EXIT_NOT_INSTALLED
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_elevation_probe_answers_without_failing() {
        let elevated = process_is_elevated();
        assert_eq!(
            refuse_unelevated(&Maintenance::InstallAccount, || elevated).is_some(),
            !elevated
        );
    }
}
