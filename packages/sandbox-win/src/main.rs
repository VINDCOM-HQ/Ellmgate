#[cfg(windows)]
mod account_install;
#[cfg(windows)]
mod account_launch;
#[cfg(windows)]
mod acl_entries;
mod appcontainer;
mod args;
#[cfg(windows)]
mod dpapi;
#[cfg(any(windows, test))]
mod elevation;
#[cfg(windows)]
mod env;
#[cfg(windows)]
mod firewall_install;
#[cfg(any(windows, test))]
mod firewall_marker;
#[cfg(any(windows, test))]
mod firewall_policy;
#[cfg(any(windows, test))]
mod grant_record;
#[cfg(windows)]
mod job;
#[cfg(any(windows, test))]
mod launch_plan;
#[cfg(windows)]
mod loopback;
#[cfg(any(windows, test))]
mod loopback_gc;
#[cfg(any(windows, test))]
mod loopback_scope;
mod maintenance;
#[cfg(windows)]
mod marker_store;
#[cfg(any(windows, test))]
mod protected_roots;
#[cfg(windows)]
mod read_grant;
#[cfg(windows)]
mod registry;
#[cfg(any(windows, test))]
mod sandbox_account;
#[cfg(windows)]
mod self_image;
#[cfg(any(windows, test))]
mod shell_command;
#[cfg(windows)]
mod sid_bytes;
#[cfg(windows)]
mod spawn;
#[cfg(windows)]
mod startup_info;
#[cfg(windows)]
mod token;
#[cfg(windows)]
mod wfp;
#[cfg(windows)]
mod win_security;
#[cfg(windows)]
mod write_grant;
#[cfg(any(windows, test))]
mod write_scope;

use args::Args;
use clap::Parser;

const EXIT_ARG_ERROR: i32 = 2;

const EXIT_SETUP_FAILURE: i32 = 3;

fn main() {
    #[cfg(windows)]
    if spawn::harden_process_search_paths().is_err() {
        eprintln!("ellmgate-sandbox: Win32 setup failed");
        std::process::exit(EXIT_SETUP_FAILURE);
    }
    let raw = match ellmgate_process_self::arguments() {
        Ok(raw) => raw,
        Err(error) => {
            eprintln!("ellmgate-sandbox: {error}");
            std::process::exit(EXIT_ARG_ERROR);
        }
    };
    match maintenance::parse_maintenance(&raw) {
        maintenance::MaintenanceParse::NotMaintenance => {}
        maintenance::MaintenanceParse::UnexpectedArguments => {
            eprintln!("ellmgate-sandbox: maintenance commands take no arguments");
            std::process::exit(EXIT_ARG_ERROR);
        }
        maintenance::MaintenanceParse::Command(command) => run_maintenance(command),
    }

    let parsed = match Args::try_parse() {
        Ok(a) => a,
        Err(e) => {
            let _ = e.print();
            std::process::exit(if e.use_stderr() { EXIT_ARG_ERROR } else { 0 });
        }
    };

    #[cfg(windows)]
    {
        match spawn::run(parsed) {
            Ok(code) => std::process::exit(code),
            Err(error) => {
                eprintln!(
                    "ellmgate-sandbox: Win32 setup failed: {}",
                    setup_failure(&error)
                );
                std::process::exit(EXIT_SETUP_FAILURE);
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = parsed;
        eprintln!("ellmgate-sandbox: not supported on this platform");
        std::process::exit(EXIT_SETUP_FAILURE);
    }
}

#[cfg(windows)]
fn setup_failure(error: &anyhow::Error) -> String {
    let code = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<windows::core::Error>())
        .map(|win32| format!(" (HRESULT 0x{:08X})", win32.code().0))
        .unwrap_or_default();
    format!("{error}{code}")
}

#[cfg(windows)]
fn run_maintenance(command: maintenance::Maintenance) -> ! {
    if let Some(code) = elevation::refuse_unelevated(&command, elevation::process_is_elevated) {
        std::process::exit(code);
    }
    if let Some(code) = account_install::run(&command) {
        std::process::exit(code);
    }
    let code = match &command {
        maintenance::Maintenance::Cleanup(request) => spawn::run_cleanup(request),
        maintenance::Maintenance::AccountRequest(path) => match account_launch::run_request(path) {
            Ok(code) => code,
            Err(error) => {
                eprintln!(
                    "ellmgate-sandbox: Win32 setup failed: {}",
                    setup_failure(&error)
                );
                EXIT_SETUP_FAILURE
            }
        },
        other => firewall_install::run(other),
    };
    std::process::exit(code)
}

#[cfg(not(windows))]
fn run_maintenance(command: maintenance::Maintenance) -> ! {
    let _ = command;
    eprintln!("ellmgate-sandbox: not supported on this platform");
    std::process::exit(EXIT_SETUP_FAILURE)
}
