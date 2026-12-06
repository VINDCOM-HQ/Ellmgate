use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, Result};

#[cfg(target_os = "macos")]
pub const LOG_FOLDER_HELPER: &str = "/Library/Application Support/ellmgate/bin/ellmgate-logdir";
#[cfg(not(target_os = "macos"))]
pub const LOG_FOLDER_HELPER: &str = "/usr/libexec/ellmgate/ellmgate-logdir";
const CREATE_VERB: &str = "create";
const CREATED_EXIT_CODE: i32 = 0;
const FOREIGN_EXIT_CODE: i32 = 6;
const UNMARKED_EXIT_CODE: i32 = 10;
const CREATE_FAILED: &str = "could not create the per-user log folder";
const HELPER_FAILED: &str =
    "could not create the per-user log folder, and the log folder helper did not create it either";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HelperResult {
    Created,
    Foreign,
    Unmarked,
    Unavailable,
}

pub fn helper_result(exit_code: Option<i32>) -> HelperResult {
    match exit_code {
        Some(CREATED_EXIT_CODE) => HelperResult::Created,
        Some(FOREIGN_EXIT_CODE) => HelperResult::Foreign,
        Some(UNMARKED_EXIT_CODE) => HelperResult::Unmarked,
        _ => HelperResult::Unavailable,
    }
}

pub(crate) trait HelperRunner {
    fn run(&self) -> Option<i32>;
}

pub(crate) struct InstalledHelper;

impl HelperRunner for InstalledHelper {
    fn run(&self) -> Option<i32> {
        let helper = Path::new(LOG_FOLDER_HELPER);
        crate::machine_trust::verify_protected_executable(helper).ok()?;
        Command::new(helper)
            .arg(CREATE_VERB)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()?
            .code()
    }
}

pub(crate) fn create_after_refusal(path: &Path, refusal: io::Error) -> Result<()> {
    create_after_refusal_with(path, refusal, own_machine_folder(), &InstalledHelper)
}

pub(crate) fn create_after_refusal_with(
    path: &Path,
    refusal: io::Error,
    own_machine_folder: Option<PathBuf>,
    helper: &impl HelperRunner,
) -> Result<()> {
    let applies = refusal.kind() == io::ErrorKind::PermissionDenied
        && own_machine_folder.as_deref() == Some(path);
    if !applies {
        return Err(refusal).context(CREATE_FAILED);
    }
    match helper_result(helper.run()) {
        HelperResult::Created | HelperResult::Foreign => Ok(()),
        HelperResult::Unmarked | HelperResult::Unavailable => Err(refusal).context(HELPER_FAILED),
    }
}

fn own_machine_folder() -> Option<PathBuf> {
    let machine = crate::layout::machine_logs_dir().ok()?;
    Some(machine.join(crate::layout::account_id().ok()?))
}

#[cfg(test)]
#[path = "machine_log_helper_tests.rs"]
mod tests;
