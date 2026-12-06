use std::path::PathBuf;

pub const ACCOUNT_REQUEST_FLAG: &str = "--account-request";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Maintenance {
    InstallFirewall,
    UninstallFirewall,
    FirewallStatus,
    GcLoopback,
    InstallAccount,
    UninstallAccount,
    AccountStatus,
    Cleanup(CleanupRequest),
    AccountRequest(PathBuf),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CleanupRequest {
    pub apply: bool,
    pub keep: Vec<PathBuf>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MaintenanceParse {
    NotMaintenance,
    Command(Maintenance),
    UnexpectedArguments,
}

fn verb(raw: &str) -> Option<Maintenance> {
    match raw {
        "install-firewall" => Some(Maintenance::InstallFirewall),
        "uninstall-firewall" => Some(Maintenance::UninstallFirewall),
        "firewall-status" => Some(Maintenance::FirewallStatus),
        "gc-loopback" => Some(Maintenance::GcLoopback),
        "install-account" => Some(Maintenance::InstallAccount),
        "uninstall-account" => Some(Maintenance::UninstallAccount),
        "account-status" => Some(Maintenance::AccountStatus),
        _ => None,
    }
}

fn absolute(raw: &str) -> Option<PathBuf> {
    let path = PathBuf::from(raw);
    let clean = !raw.is_empty()
        && !raw.contains(['\0', '\r', '\n'])
        && path.is_absolute()
        && !path.components().any(|part| {
            matches!(
                part,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        });
    clean.then_some(path)
}

fn parse_cleanup(rest: &[String]) -> MaintenanceParse {
    let mut apply = false;
    let mut keep: Vec<PathBuf> = Vec::new();
    let mut index = 0;
    while index < rest.len() {
        match rest[index].as_str() {
            "--apply" if !apply => {
                apply = true;
                index += 1;
            }
            "--keep" => match rest.get(index + 1).and_then(|raw| absolute(raw)) {
                Some(path) => {
                    keep.push(path);
                    index += 2;
                }
                None => return MaintenanceParse::UnexpectedArguments,
            },
            _ => return MaintenanceParse::UnexpectedArguments,
        }
    }
    MaintenanceParse::Command(Maintenance::Cleanup(CleanupRequest { apply, keep }))
}

fn parse_account_request(rest: &[String]) -> MaintenanceParse {
    match rest {
        [path] => absolute(path).map_or(MaintenanceParse::UnexpectedArguments, |path| {
            MaintenanceParse::Command(Maintenance::AccountRequest(path))
        }),
        _ => MaintenanceParse::UnexpectedArguments,
    }
}

pub fn parse_maintenance(args_after_program: &[String]) -> MaintenanceParse {
    let Some(first) = args_after_program.first() else {
        return MaintenanceParse::NotMaintenance;
    };
    let rest = &args_after_program[1..];
    if first == "cleanup" {
        return parse_cleanup(rest);
    }
    if first == ACCOUNT_REQUEST_FLAG {
        return parse_account_request(rest);
    }
    let Some(command) = verb(first) else {
        return MaintenanceParse::NotMaintenance;
    };
    if rest.is_empty() {
        MaintenanceParse::Command(command)
    } else {
        MaintenanceParse::UnexpectedArguments
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn recognises_each_verb() {
        assert_eq!(
            parse_maintenance(&args(&["install-firewall"])),
            MaintenanceParse::Command(Maintenance::InstallFirewall)
        );
        assert_eq!(
            parse_maintenance(&args(&["uninstall-firewall"])),
            MaintenanceParse::Command(Maintenance::UninstallFirewall)
        );
        assert_eq!(
            parse_maintenance(&args(&["firewall-status"])),
            MaintenanceParse::Command(Maintenance::FirewallStatus)
        );
        assert_eq!(
            parse_maintenance(&args(&["gc-loopback"])),
            MaintenanceParse::Command(Maintenance::GcLoopback)
        );
    }

    #[test]
    fn recognises_the_account_verbs() {
        for (raw, expected) in [
            ("install-account", Maintenance::InstallAccount),
            ("uninstall-account", Maintenance::UninstallAccount),
            ("account-status", Maintenance::AccountStatus),
        ] {
            assert_eq!(
                parse_maintenance(&args(&[raw])),
                MaintenanceParse::Command(expected)
            );
            assert_eq!(
                parse_maintenance(&args(&[raw, "--force"])),
                MaintenanceParse::UnexpectedArguments
            );
        }
    }

    #[cfg(windows)]
    const KEEP: &str = r"C:\work\repo";
    #[cfg(not(windows))]
    const KEEP: &str = "/work/repo";

    #[test]
    fn cleanup_is_a_dry_run_unless_apply_is_given() {
        assert_eq!(
            parse_maintenance(&args(&["cleanup"])),
            MaintenanceParse::Command(Maintenance::Cleanup(CleanupRequest {
                apply: false,
                keep: Vec::new()
            }))
        );
        assert_eq!(
            parse_maintenance(&args(&["cleanup", "--keep", KEEP, "--apply"])),
            MaintenanceParse::Command(Maintenance::Cleanup(CleanupRequest {
                apply: true,
                keep: vec![PathBuf::from(KEEP)]
            }))
        );
    }

    #[test]
    fn cleanup_refuses_relative_paths_unknown_flags_and_a_repeated_apply() {
        for bad in [
            &["cleanup", "--keep", "relative"][..],
            &["cleanup", "--keep"][..],
            &["cleanup", "--force"][..],
            &["cleanup", "--apply", "--apply"][..],
        ] {
            assert_eq!(
                parse_maintenance(&args(bad)),
                MaintenanceParse::UnexpectedArguments,
                "{bad:?}"
            );
        }
    }

    #[test]
    fn an_account_request_needs_exactly_one_absolute_path() {
        assert_eq!(
            parse_maintenance(&args(&["--account-request", KEEP])),
            MaintenanceParse::Command(Maintenance::AccountRequest(PathBuf::from(KEEP)))
        );
        assert_eq!(
            parse_maintenance(&args(&["--account-request", "relative"])),
            MaintenanceParse::UnexpectedArguments
        );
        assert_eq!(
            parse_maintenance(&args(&["--account-request"])),
            MaintenanceParse::UnexpectedArguments
        );
    }

    #[test]
    fn gc_loopback_takes_no_arguments() {
        assert_eq!(
            parse_maintenance(&args(&["gc-loopback", "--force"])),
            MaintenanceParse::UnexpectedArguments
        );
        assert_eq!(
            parse_maintenance(&args(&["--gc-loopback"])),
            MaintenanceParse::NotMaintenance
        );
    }

    #[test]
    fn sandbox_invocations_are_not_maintenance() {
        assert_eq!(
            parse_maintenance(&args(&["--mode", "strict"])),
            MaintenanceParse::NotMaintenance
        );
        assert_eq!(parse_maintenance(&[]), MaintenanceParse::NotMaintenance);
    }

    #[test]
    fn a_verb_after_other_arguments_is_not_maintenance() {
        assert_eq!(
            parse_maintenance(&args(&["--mode", "install-firewall"])),
            MaintenanceParse::NotMaintenance
        );
    }

    #[test]
    fn verbs_are_case_sensitive() {
        assert_eq!(
            parse_maintenance(&args(&["INSTALL-FIREWALL"])),
            MaintenanceParse::NotMaintenance
        );
    }

    #[test]
    fn extra_arguments_are_rejected() {
        assert_eq!(
            parse_maintenance(&args(&["install-firewall", "--force"])),
            MaintenanceParse::UnexpectedArguments
        );
    }
}
