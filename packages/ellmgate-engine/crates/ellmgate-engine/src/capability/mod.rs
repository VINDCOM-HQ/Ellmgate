mod analysis;
pub(crate) mod classes;
mod cmd;
mod code;
pub(crate) mod controls;
mod controls_contract;
mod credentials;
mod destinations;
pub(crate) mod gate;
mod git;
mod interpreters;
mod known;
pub(crate) mod ledger;
mod native;
mod options;
mod posix;
mod powershell;
pub(crate) mod precedence;
mod programs;
mod readonly;
mod readonly_rules;
mod repo_config;
pub(crate) use repo_config::{Bounded, bounded_text};
pub(crate) mod resolve;
pub(crate) mod script_pins;
mod scripts;
mod sed_script;
pub(crate) mod shell_targets;
pub(crate) mod surroundings;
mod target_screen;
mod targets;
pub(crate) mod tool_call;
mod words;

use std::borrow::Cow;
use std::collections::BTreeSet;

pub(crate) use analysis::located;
pub use analysis::{Analysis, Dialect};

pub const PERMISSION_PREFIX: &str = "capability:";
pub const LEGACY_PERMISSION_PREFIX: &str = "bash:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Capability {
    FileDelete,
    FileWrite,
    FilePermission,
    NetworkOutbound,
    NetworkListen,
    ProcessControl,
    PackageInstall,
    SystemAdmin,
    PrivilegeEscalation,
    ArbitraryCode,
    ContainerExec,
    GitDestructive,
    DestructiveIo,
    DiskWriteBulk,
    PersistenceWrite,
    RootDelete,
    CredentialStoreWrite,
}

impl Capability {
    pub const ALL: [Capability; 17] = [
        Capability::FileDelete,
        Capability::FileWrite,
        Capability::FilePermission,
        Capability::NetworkOutbound,
        Capability::NetworkListen,
        Capability::ProcessControl,
        Capability::PackageInstall,
        Capability::SystemAdmin,
        Capability::PrivilegeEscalation,
        Capability::ArbitraryCode,
        Capability::ContainerExec,
        Capability::GitDestructive,
        Capability::DestructiveIo,
        Capability::DiskWriteBulk,
        Capability::PersistenceWrite,
        Capability::RootDelete,
        Capability::CredentialStoreWrite,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Capability::FileDelete => "file_delete",
            Capability::FileWrite => "file_write",
            Capability::FilePermission => "file_permission",
            Capability::NetworkOutbound => "network_outbound",
            Capability::NetworkListen => "network_listen",
            Capability::ProcessControl => "process_control",
            Capability::PackageInstall => "package_install",
            Capability::SystemAdmin => "system_admin",
            Capability::PrivilegeEscalation => "privilege_escalation",
            Capability::ArbitraryCode => "arbitrary_code",
            Capability::ContainerExec => "container_exec",
            Capability::GitDestructive => "git_destructive",
            Capability::DestructiveIo => "destructive_io",
            Capability::DiskWriteBulk => "disk_write_bulk",
            Capability::PersistenceWrite => "persistence_write",
            Capability::RootDelete => "root_delete",
            Capability::CredentialStoreWrite => "credential_store_write",
        }
    }

    pub fn activity(self) -> &'static str {
        match self {
            Capability::PersistenceWrite => "changing startup and persistence files",
            Capability::RootDelete => "deleting a drive, home or workspace root",
            Capability::CredentialStoreWrite => "changing a credential store",
            other => crate::refusal_classes::label(other.name()),
        }
    }

    pub fn from_name(name: &str) -> Option<Capability> {
        Capability::ALL
            .into_iter()
            .find(|capability| capability.name() == name)
    }

    pub fn permission(self) -> String {
        format!("{PERMISSION_PREFIX}{}", self.name())
    }

    pub fn from_permission(permission: &str) -> Option<Capability> {
        permission
            .strip_prefix(PERMISSION_PREFIX)
            .or_else(|| permission.strip_prefix(LEGACY_PERMISSION_PREFIX))
            .and_then(Capability::from_name)
    }

    pub fn asks_by_default(self) -> bool {
        !matches!(
            self,
            Capability::FileWrite | Capability::PersistenceWrite | Capability::RootDelete
        )
    }
}

pub fn canonical_permission(permission: &str) -> Cow<'_, str> {
    match permission.strip_prefix(LEGACY_PERMISSION_PREFIX) {
        Some(rest) => Cow::Owned(format!("{PERMISSION_PREFIX}{rest}")),
        None => Cow::Borrowed(permission),
    }
}

pub fn is_capability_permission(permission: &str) -> bool {
    canonical_permission(permission).starts_with(PERMISSION_PREFIX)
}

pub type CapabilitySet = BTreeSet<Capability>;

#[cfg(test)]
pub fn analyse(
    command: &str,
    dialect: Dialect,
    scripts: &dyn Fn(&str) -> Option<String>,
    trusted: &dyn Fn(&str) -> bool,
) -> Analysis {
    let fixed = surroundings::Fixed { scripts, trusted };
    analysis::analyse_top(command, dialect, &fixed)
}

pub(crate) fn analyse_in(
    command: &str,
    dialect: Dialect,
    surroundings: &dyn surroundings::Surroundings,
) -> Analysis {
    analysis::analyse_top(command, dialect, surroundings)
}

pub(crate) fn analyse_and_pin_for(
    session_id: &str,
    command: &str,
    shell_binary: &str,
    cwd: &str,
) -> (Analysis, script_pins::Pin) {
    let live = surroundings::Live::new(session_id, cwd);
    let analysis = analyse_in(command, Dialect::of_shell(shell_binary), &live);
    let recorded = live.recorded();
    let pin = script_pins::Pin::new(cwd, recorded.scripts).with_programs(recorded.programs);
    (analysis, pin)
}

#[cfg(test)]
pub(crate) fn analyse_and_pin(
    command: &str,
    shell_binary: &str,
    cwd: &str,
) -> (Analysis, script_pins::Pin) {
    analyse_and_pin_for("", command, shell_binary, cwd)
}

#[cfg(test)]
#[path = "support_tests.rs"]
mod test_support;

#[cfg(test)]
mod permission_tests;

#[cfg(test)]
mod posix_tests;

#[cfg(test)]
mod powershell_tests;

#[cfg(test)]
mod cmd_tests;

#[cfg(test)]
mod nested_tests;

#[cfg(test)]
mod tool_call_tests;

#[cfg(test)]
mod preset_matrix_tests;

#[cfg(test)]
mod gate_tests;

#[cfg(test)]
mod secret_files_tests;

#[cfg(test)]
mod bypass_tests;

#[cfg(test)]
mod shell_folder_tests;

#[cfg(test)]
mod classify_tests;

#[cfg(test)]
mod readonly_tests;

#[cfg(test)]
mod control_matrix_tests;

#[cfg(test)]
mod contract_parity_tests;

#[cfg(test)]
mod hierarchy_tests;

#[cfg(test)]
mod elevated_escalation_tests;

#[cfg(test)]
mod web_tool_tests;

#[cfg(test)]
mod shell_target_rule_tests;

#[cfg(test)]
mod option_bypass_tests;

#[cfg(test)]
mod parser_pass_tests;
