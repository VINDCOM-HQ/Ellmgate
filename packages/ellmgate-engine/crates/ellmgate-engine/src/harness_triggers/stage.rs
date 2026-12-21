use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use ellmgate_engine_config::{CheckInterpreter, CheckScript};

use crate::shell_cwd_probe::ShellFamily;

const STAGE_STEM: &str = "harness-check";
const CMD_UNSAFE: [char; 5] = ['"', '%', '!', '\r', '\n'];
const POWERSHELL_SINGLE_QUOTES: [char; 5] = ['\'', '\u{2018}', '\u{2019}', '\u{201A}', '\u{201B}'];
const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(30 * 60);

static LEFT_BEHIND: LazyLock<Mutex<Vec<PathBuf>>> = LazyLock::new(|| Mutex::new(Vec::new()));

tokio::task_local! {
    static RUNNING: PathBuf;
}

pub(crate) fn running<F: std::future::Future>(
    staged: &StagedScript,
    work: F,
) -> tokio::task::futures::TaskLocalFuture<PathBuf, F> {
    RUNNING.scope(staged.path.clone(), work)
}

fn comparable(text: &str) -> String {
    let slashed = text.replace('\\', "/");
    if cfg!(windows) {
        slashed.to_lowercase()
    } else {
        slashed
    }
}

pub(crate) fn launches_running<'a>(mut args: impl Iterator<Item = &'a str>) -> bool {
    RUNNING
        .try_with(|path| {
            let staged = comparable(&path.to_string_lossy());
            path.is_file() && args.any(|arg| comparable(arg) == staged)
        })
        .unwrap_or(false)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StageError {
    Create(String),
    DigestMismatch,
    Unquotable,
}

impl StageError {
    pub(crate) const fn code(&self) -> &'static str {
        match self {
            Self::Create(_) => "stage_failed",
            Self::DigestMismatch => "digest_mismatch",
            Self::Unquotable => "unsupported_shell",
        }
    }

    pub(crate) fn message(&self, name: &str) -> String {
        match self {
            Self::Create(_) => {
                format!("Not run: the check script `{name}` could not be prepared to run.")
            }
            Self::DigestMismatch => format!(
                "Not run: the check script `{name}` does not match the digest your administrator signed."
            ),
            Self::Unquotable => format!(
                "Not run: the check script `{name}` cannot be started safely from this machine's shell."
            ),
        }
    }
}

#[derive(Debug)]
pub(crate) struct StageDir {
    path: PathBuf,
}

impl StageDir {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for StageDir {
    fn drop(&mut self) {
        if remove(&self.path).is_err() {
            LEFT_BEHIND
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(self.path.clone());
        }
    }
}

#[derive(Debug)]
pub(crate) struct StagedScript {
    path: PathBuf,
    digest: String,
    interpreter: CheckInterpreter,
    _dir: StageDir,
}

impl StagedScript {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    #[cfg(test)]
    pub(crate) fn folder(&self) -> &Path {
        self._dir.path()
    }

    pub(crate) const fn interpreter(&self) -> CheckInterpreter {
        self.interpreter
    }
}

fn remove(path: &Path) -> std::io::Result<()> {
    ellmgate_safe_remove::remove_dir_all_checked(path)
}

pub(crate) fn sweep() {
    let waiting: Vec<PathBuf> =
        std::mem::take(&mut *LEFT_BEHIND.lock().unwrap_or_else(PoisonError::into_inner));
    let still: Vec<PathBuf> = waiting
        .into_iter()
        .filter(|path| remove(path).is_err())
        .collect();
    LEFT_BEHIND
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .extend(still);
}

fn stale(path: &Path, older_than: std::time::Duration) -> bool {
    let named = path.file_name().is_some_and(|name| {
        name.to_string_lossy()
            .starts_with(&format!("{STAGE_STEM}-"))
    });
    let aged = std::fs::symlink_metadata(path)
        .ok()
        .filter(std::fs::Metadata::is_dir)
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age >= older_than);
    named && aged
}

pub(crate) fn sweep_stale(base: &Path, older_than: std::time::Duration) -> usize {
    std::fs::read_dir(base)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| stale(path, older_than))
        .filter(|path| remove(path).is_ok())
        .count()
}

pub(crate) fn sweep_at_start() {
    sweep_stale(&crate::config::harness_checks_dir(), STALE_AFTER);
}

const fn extension(interpreter: CheckInterpreter) -> &'static str {
    match interpreter {
        CheckInterpreter::Sh | CheckInterpreter::Bash => "sh",
        CheckInterpreter::Pwsh => "ps1",
        CheckInterpreter::Python => "py",
        CheckInterpreter::Node => "js",
    }
}

fn write_private(path: &Path, content: &str) -> anyhow::Result<()> {
    let mut file = ellmgate_local_storage::scratch_file::create_new_private(path)?;
    file.write_all(content.as_bytes())?;
    file.sync_all()?;
    Ok(())
}

pub(crate) fn stage(script: &CheckScript, scratch: &Path) -> Result<StagedScript, StageError> {
    let folder = ellmgate_local_storage::scratch_file::create_private_run_dir(scratch, STAGE_STEM)
        .map_err(|error| StageError::Create(error.to_string()))?;
    let dir = StageDir { path: folder };
    let path = dir
        .path()
        .join(format!("{}.{}", script.name, extension(script.interpreter)));
    write_private(&path, &script.content).map_err(|error| StageError::Create(error.to_string()))?;
    let staged = StagedScript {
        path,
        digest: script.digest.clone(),
        interpreter: script.interpreter,
        _dir: dir,
    };
    verify(&staged)?;
    Ok(staged)
}

pub(crate) fn verify(staged: &StagedScript) -> Result<(), StageError> {
    let bytes = std::fs::read(&staged.path).map_err(|_| StageError::DigestMismatch)?;
    let found = crate::skill_integrity::digest(&bytes);
    if crate::skill_integrity::constant_time_eq(&found, &staged.digest) {
        Ok(())
    } else {
        Err(StageError::DigestMismatch)
    }
}

fn program(interpreter: CheckInterpreter) -> &'static [&'static str] {
    match interpreter {
        CheckInterpreter::Sh => &["sh"],
        CheckInterpreter::Bash => &["bash"],
        CheckInterpreter::Pwsh => &["pwsh", "-NoProfile", "-NonInteractive", "-File"],
        CheckInterpreter::Python if cfg!(windows) => &["python"],
        CheckInterpreter::Python => &["python3"],
        CheckInterpreter::Node => &["node"],
    }
}

fn powershell_doubled(text: &str) -> String {
    text.chars()
        .flat_map(|character| {
            let times = if POWERSHELL_SINGLE_QUOTES.contains(&character) {
                2
            } else {
                1
            };
            std::iter::repeat_n(character, times)
        })
        .collect()
}

pub(crate) fn quoted(text: &str, dialect: ShellFamily) -> Option<String> {
    match dialect {
        ShellFamily::Posix => Some(format!("'{}'", text.replace('\'', r"'\''"))),
        ShellFamily::PowerShell => Some(format!("'{}'", powershell_doubled(text))),
        ShellFamily::Fish => Some(format!(
            "'{}'",
            text.replace('\\', r"\\").replace('\'', r"\'")
        )),
        ShellFamily::Cmd if !text.contains(CMD_UNSAFE) => Some(format!("\"{text}\"")),
        ShellFamily::Cmd | ShellFamily::Nu | ShellFamily::Other => None,
    }
}

pub(crate) fn command(
    staged: &StagedScript,
    interpreter: CheckInterpreter,
    dialect: ShellFamily,
) -> Result<String, StageError> {
    let path = staged.path.to_string_lossy();
    let script = quoted(&path, dialect).ok_or(StageError::Unquotable)?;
    let mut words: Vec<String> = program(interpreter)
        .iter()
        .map(|word| (*word).to_string())
        .collect();
    words.push(script);
    Ok(words.join(" "))
}

#[cfg(not(test))]
fn checks_root(_storage: &crate::storage::Storage) -> PathBuf {
    crate::config::harness_checks_dir()
}

#[cfg(test)]
fn checks_root(storage: &crate::storage::Storage) -> PathBuf {
    storage.root().join(crate::config::HARNESS_CHECKS_DIR)
}

pub(crate) fn base_for(storage: &crate::storage::Storage) -> PathBuf {
    checks_root(storage)
}
