#[cfg(any(unix, test))]
mod decision;
#[cfg(any(unix, test))]
mod outcome;
#[cfg(unix)]
mod system;

use std::io::Write;
use std::process::ExitCode;

#[cfg(unix)]
fn main() -> ExitCode {
    let outcome = run();
    if let Some(message) = outcome.message() {
        let _ = writeln!(std::io::stderr(), "ellmgate-logdir: {message}");
    }
    ExitCode::from(outcome.code())
}

#[cfg(unix)]
fn run() -> outcome::Outcome {
    use ellmgate_logdir_sys as sys;

    sys::clear_environment();
    let caller = decision::Caller {
        uid: sys::real_uid(),
        gid: sys::real_gid(),
    };
    let privileged = sys::effective_uid() == 0;
    let outcome = act(caller, privileged);
    if privileged && sys::become_real_user(caller.uid).is_err() {
        return outcome::Outcome::PrivilegesKept;
    }
    outcome
}

#[cfg(unix)]
fn act(caller: decision::Caller, privileged: bool) -> outcome::Outcome {
    let arguments: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if !decision::is_create_request(&arguments) {
        return outcome::Outcome::Usage;
    }
    if !privileged {
        return outcome::Outcome::NotPrivileged;
    }
    match system::open_log_root() {
        Ok(root) => decision::ensure_own_folder(&root, caller),
        Err(refused) => refused,
    }
}

#[cfg(not(unix))]
fn main() -> ExitCode {
    let _ = writeln!(
        std::io::stderr(),
        "ellmgate-logdir: not supported on this operating system"
    );
    ExitCode::from(9)
}
