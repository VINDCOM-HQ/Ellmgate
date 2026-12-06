use std::path::Path;
use std::time::Duration;

pub const UNAVAILABLE: &str = "linux_sandbox_unavailable";
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
pub const PROBE_PATH: &str = "/usr/bin:/bin";
pub const PROBE_ARGS: [&str; 13] = [
    "--die-with-parent",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--ro-bind",
    "/",
    "/",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--",
    "/bin/true",
];
pub const MAX_USER_NAMESPACES: &str = "/proc/sys/user/max_user_namespaces";
pub const UNPRIVILEGED_USERNS_CLONE: &str = "/proc/sys/kernel/unprivileged_userns_clone";
pub const APPARMOR_RESTRICT_USERNS: &str = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
pub const OWN_APPARMOR_LABEL: &str = "/proc/self/attr/current";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cause {
    UsernsDisabled,
    UsernsCloneDisabled,
    UsernsApparmorRestricted,
    BwrapMissing,
    BwrapPrivileged,
    ProbeFailed,
}

impl Cause {
    pub const ALL: [Self; 6] = [
        Self::UsernsDisabled,
        Self::UsernsCloneDisabled,
        Self::UsernsApparmorRestricted,
        Self::BwrapMissing,
        Self::BwrapPrivileged,
        Self::ProbeFailed,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::UsernsDisabled => "userns_disabled",
            Self::UsernsCloneDisabled => "userns_clone_disabled",
            Self::UsernsApparmorRestricted => "userns_apparmor_restricted",
            Self::BwrapMissing => "bwrap_missing",
            Self::BwrapPrivileged => "bwrap_privileged",
            Self::ProbeFailed => "probe_failed",
        }
    }

    pub const fn host_setting(self) -> &'static str {
        match self {
            Self::UsernsDisabled => {
                "unprivileged user namespaces are switched off on this host (user.max_user_namespaces is 0)"
            }
            Self::UsernsCloneDisabled => {
                "unprivileged user namespaces are switched off on this host (kernel.unprivileged_userns_clone is 0)"
            }
            Self::UsernsApparmorRestricted => {
                "AppArmor restricts unprivileged user namespaces on this host (kernel.apparmor_restrict_unprivileged_userns is 1) and the Ellmgate AppArmor profile is not loaded"
            }
            Self::BwrapMissing => "bubblewrap is not installed on this host",
            Self::BwrapPrivileged => {
                "the installed bubblewrap is setuid or setgid, which Ellmgate refuses to use"
            }
            Self::ProbeFailed => "bubblewrap could not create its sandbox on this host",
        }
    }

    pub fn audit_reason(self, prefix: &str) -> String {
        format!("{prefix}_{}", self.code())
    }
}

pub fn diagnose(read: &dyn Fn(&str) -> Option<String>) -> Cause {
    let setting = |path: &str| read(path).map(|value| value.trim().to_string());
    if setting(MAX_USER_NAMESPACES).as_deref() == Some("0") {
        return Cause::UsernsDisabled;
    }
    if setting(UNPRIVILEGED_USERNS_CLONE).as_deref() == Some("0") {
        return Cause::UsernsCloneDisabled;
    }
    let restricted = setting(APPARMOR_RESTRICT_USERNS).as_deref() == Some("1");
    let unconfined = read(OWN_APPARMOR_LABEL)
        .is_some_and(|label| label.trim_end_matches(['\0', '\n']).trim() == "unconfined");
    if restricted && unconfined {
        return Cause::UsernsApparmorRestricted;
    }
    Cause::ProbeFailed
}

pub const fn is_privileged_mode(mode: u32) -> bool {
    mode & 0o6000 != 0
}

#[cfg(unix)]
pub fn is_privileged(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).is_ok_and(|metadata| is_privileged_mode(metadata.mode()))
}

#[cfg(not(unix))]
pub fn is_privileged(_path: &Path) -> bool {
    false
}

pub fn read_setting(path: &str) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

pub fn probe_command(bwrap: &Path) -> std::process::Command {
    bwrap_command(bwrap, &PROBE_ARGS)
}

pub fn bwrap_command(bwrap: &Path, args: &[&str]) -> std::process::Command {
    let mut command = std::process::Command::new(bwrap);
    command
        .args(args)
        .env_clear()
        .env("PATH", PROBE_PATH)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    command
}

pub fn run_probe(bwrap: &Path) -> bool {
    run_bounded(probe_command(bwrap))
}

pub fn run_bounded(mut command: std::process::Command) -> bool {
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if started.elapsed() < PROBE_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

pub fn assess(bwrap: Option<&Path>) -> Result<(), Cause> {
    let Some(bwrap) = bwrap else {
        return Err(Cause::BwrapMissing);
    };
    if is_privileged(bwrap) {
        return Err(Cause::BwrapPrivileged);
    }
    if run_probe(bwrap) {
        return Ok(());
    }
    Err(diagnose(&read_setting))
}

#[cfg(test)]
#[path = "bwrap_probe_tests.rs"]
mod tests;
