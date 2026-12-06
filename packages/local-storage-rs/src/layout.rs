use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};

pub const TEST_HOME_ENV: &str = "ELLMGATE_TEST_HOME";
pub const STORAGE_DIR: &str = "storage";
pub const SECURE_DIR: &str = "secure";
pub const STATE_DIR: &str = "state";
pub const LOGS_DIR: &str = "logs";
pub const CACHE_DIR: &str = "cache";
pub const PREFS_DIR: &str = "prefs";
pub const TMP_DIR: &str = "tmp";
pub const MANAGED_DIR: &str = "managed";
pub const MANAGED_SANDBOX_DIR: &str = "managed-sandbox";
pub const EGRESS_DIR: &str = "egress";
pub const NETPROXY_RUNS_DIR: &str = "netproxy";
pub const SANDBOX_HIDDEN_DIRS: [&str; 7] = [
    STATE_DIR,
    SECURE_DIR,
    STORAGE_DIR,
    TMP_DIR,
    LOGS_DIR,
    PREFS_DIR,
    CACHE_DIR,
];
pub const USER_LAYOUT_UNAVAILABLE: &str = "Ellmgate cannot locate this account's own folders (the account has no absolute home folder in the operating-system account database, or the per-user application data folder is unavailable) and refuses to start rather than keep data in the working folder";
const MACHINE_LOGS_IN_TEST_HOME: &str = "machine-logs";
#[cfg(any(target_os = "windows", target_os = "macos"))]
const WINDOWS_MACHINE_LOGS_PARENT: &str = "Ellmgate";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UserLayout {
    pub root: PathBuf,
    pub storage: PathBuf,
    pub secure: PathBuf,
    pub state: PathBuf,
    pub logs: PathBuf,
    pub cache: PathBuf,
    pub prefs: PathBuf,
    pub tmp: PathBuf,
    pub managed: PathBuf,
    pub sandbox_scratch: PathBuf,
}

impl UserLayout {
    pub fn at(root: PathBuf) -> Self {
        Self {
            storage: root.join(STORAGE_DIR),
            secure: root.join(SECURE_DIR),
            state: root.join(STATE_DIR),
            logs: root.join(LOGS_DIR),
            cache: root.join(CACHE_DIR),
            prefs: root.join(PREFS_DIR),
            tmp: root.join(TMP_DIR),
            managed: root.join(MANAGED_DIR),
            sandbox_scratch: root.join(MANAGED_SANDBOX_DIR),
            root,
        }
    }

    pub fn for_home(home: &Path) -> Self {
        Self::at(user_root_under(home))
    }

    pub fn resolve() -> Result<Self> {
        match test_home() {
            Some(home) => Ok(Self::for_home(&home)),
            None => account_root().map(Self::at),
        }
    }

    pub fn ensure_tmp(&self) -> Result<PathBuf> {
        ensure_private_dir(&self.tmp)?;
        Ok(self.tmp.clone())
    }

    pub fn egress(&self) -> PathBuf {
        self.root.join(EGRESS_DIR)
    }

    pub fn netproxy_runs(&self) -> PathBuf {
        self.state.join(NETPROXY_RUNS_DIR)
    }
}

pub fn require_user_layout() -> Result<UserLayout> {
    let layout = UserLayout::resolve().context(USER_LAYOUT_UNAVAILABLE)?;
    usable_layout(layout)
}

pub fn require_user_layout_under(home: &Path) -> Result<UserLayout> {
    usable_layout(UserLayout::for_home(home))
}

pub(crate) fn usable_layout(layout: UserLayout) -> Result<UserLayout> {
    if !layout.root.is_absolute() {
        bail!(USER_LAYOUT_UNAVAILABLE)
    }
    Ok(layout)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MachineLayout {
    pub config: PathBuf,
    pub logs: PathBuf,
}

impl MachineLayout {
    pub fn resolve() -> Result<Self> {
        let config = crate::managed_paths::machine_dir()?;
        match test_home() {
            Some(home) => Ok(Self {
                config,
                logs: home.join(MACHINE_LOGS_IN_TEST_HOME),
            }),
            None => Ok(Self {
                config,
                logs: machine_logs_dir()?,
            }),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClientLogDir {
    Machine(PathBuf),
    UserFallback(PathBuf, LogFallback),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LogFallback {
    MachineFolderMissing,
    OwnFolderUnavailable,
    OwnFolderForeign,
}

impl LogFallback {
    pub const fn reason(self) -> &'static str {
        match self {
            Self::MachineFolderMissing => "machine_log_folder_missing",
            Self::OwnFolderUnavailable => "machine_log_folder_unavailable",
            Self::OwnFolderForeign => "machine_log_folder_foreign",
        }
    }

    pub const fn notice(self) -> &'static str {
        match self {
            Self::MachineFolderMissing => MACHINE_LOGS_MISSING,
            Self::OwnFolderUnavailable => OWN_MACHINE_LOGS_UNAVAILABLE,
            Self::OwnFolderForeign => OWN_MACHINE_LOGS_FOREIGN,
        }
    }
}

impl ClientLogDir {
    pub fn path(&self) -> &Path {
        match self {
            Self::Machine(path) | Self::UserFallback(path, _) => path,
        }
    }

    pub fn is_fallback(&self) -> bool {
        matches!(self, Self::UserFallback(..))
    }
}

pub fn user_root_under(home: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        return home
            .join("AppData")
            .join("Local")
            .join(crate::managed_paths::WINDOWS_USER_DIR_NAME);
    }
    if cfg!(target_os = "macos") {
        return home
            .join("Library")
            .join("Application Support")
            .join(crate::managed_paths::MANAGED_DIR_NAME);
    }
    home.join(".local")
        .join("share")
        .join(crate::managed_paths::MANAGED_DIR_NAME)
}

#[cfg(target_os = "windows")]
fn account_root() -> Result<PathBuf> {
    Ok(crate::machine_trust::local_app_data_dir()?
        .join(crate::managed_paths::WINDOWS_USER_DIR_NAME))
}

#[cfg(unix)]
fn account_root() -> Result<PathBuf> {
    Ok(user_root_under(&crate::account_home::account_home_dir()?))
}

#[cfg(not(any(unix, target_os = "windows")))]
fn account_root() -> Result<PathBuf> {
    bail!("no per-user folder is defined for this operating system")
}

#[cfg(all(
    debug_assertions,
    any(test, feature = "test-support", feature = "insecure-test-storage")
))]
pub fn test_home() -> Option<PathBuf> {
    std::env::var_os(TEST_HOME_ENV)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

#[cfg(not(all(
    debug_assertions,
    any(test, feature = "test-support", feature = "insecure-test-storage")
)))]
pub fn test_home() -> Option<PathBuf> {
    None
}

#[cfg(target_os = "windows")]
pub fn machine_logs_dir() -> Result<PathBuf> {
    Ok(crate::machine_trust::program_data_dir()?
        .join(WINDOWS_MACHINE_LOGS_PARENT)
        .join(LOGS_DIR))
}

#[cfg(target_os = "macos")]
pub fn machine_logs_dir() -> Result<PathBuf> {
    Ok(PathBuf::from("/Library/Logs").join(WINDOWS_MACHINE_LOGS_PARENT))
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn machine_logs_dir() -> Result<PathBuf> {
    Ok(PathBuf::from("/var/log").join(crate::managed_paths::MANAGED_DIR_NAME))
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn machine_logs_dir() -> Result<PathBuf> {
    bail!("no machine log folder is defined for this operating system")
}

#[cfg(unix)]
pub fn account_uid() -> Result<u32> {
    same_account(unsafe { libc::getuid() }, unsafe { libc::geteuid() })
}

#[cfg(unix)]
pub(crate) fn same_account(real: u32, effective: u32) -> Result<u32> {
    if real != effective {
        bail!(
            "the real and effective user ids differ; Ellmgate does not run with a borrowed user id"
        )
    }
    Ok(effective)
}

#[cfg(unix)]
pub fn account_id() -> Result<String> {
    account_uid().map(|uid| uid.to_string())
}

#[cfg(target_os = "windows")]
pub fn account_id() -> Result<String> {
    crate::windows_acl::current_user_sid()
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn account_id() -> Result<String> {
    bail!("no account identifier is defined for this operating system")
}

pub fn user_tmp_dir() -> Result<PathBuf> {
    UserLayout::resolve()?.ensure_tmp()
}

pub fn ensure_private_dir(path: &Path) -> Result<()> {
    crate::private_fs::create_private_root(path).map(drop)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClientLogFolder {
    pub dir: Option<PathBuf>,
    pub notice: Option<String>,
    pub fallback: Option<LogFallback>,
}

pub const MACHINE_LOGS_MISSING: &str =
    "the machine log folder is missing; logging to the per-user log folder";

pub const OWN_MACHINE_LOGS_UNAVAILABLE: &str = "this account's folder in the machine log folder does not exist and could not be created; logging to the per-user log folder";

pub const OWN_MACHINE_LOGS_FOREIGN: &str = "this account's folder in the machine log folder belongs to another account; logging to the per-user log folder";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LogDirClaim {
    Claimed,
    Foreign,
}

pub fn choose_client_log_folder() -> ClientLogFolder {
    let chosen = UserLayout::resolve().and_then(|user| {
        MachineLayout::resolve().and_then(|machine| client_log_dir(&user, &machine))
    });
    client_log_folder_from(chosen)
}

pub(crate) fn client_log_folder_from(chosen: Result<ClientLogDir>) -> ClientLogFolder {
    match chosen {
        Ok(ClientLogDir::Machine(dir)) => ClientLogFolder {
            dir: Some(dir),
            notice: None,
            fallback: None,
        },
        Ok(ClientLogDir::UserFallback(dir, fallback)) => ClientLogFolder {
            dir: Some(dir),
            notice: Some(String::from(fallback.notice())),
            fallback: Some(fallback),
        },
        Err(error) => ClientLogFolder {
            dir: None,
            notice: Some(format!("no log file is written: {error:#}")),
            fallback: None,
        },
    }
}

pub fn client_log_dir(user: &UserLayout, machine: &MachineLayout) -> Result<ClientLogDir> {
    client_log_dir_for(user, machine, &account_id()?)
}

pub(crate) fn client_log_dir_for(
    user: &UserLayout,
    machine: &MachineLayout,
    account: &str,
) -> Result<ClientLogDir> {
    if !is_directory(&machine.logs) {
        return user_fallback(user, LogFallback::MachineFolderMissing);
    }
    let own = machine.logs.join(valid_account_id(account)?);
    match claim_private_log_dir(&own) {
        Ok(LogDirClaim::Claimed) => Ok(ClientLogDir::Machine(own)),
        Ok(LogDirClaim::Foreign) => user_fallback(user, LogFallback::OwnFolderForeign),
        Err(_) if std::fs::symlink_metadata(&own).is_err() => {
            user_fallback(user, LogFallback::OwnFolderUnavailable)
        }
        Err(error) => Err(error),
    }
}

fn user_fallback(user: &UserLayout, fallback: LogFallback) -> Result<ClientLogDir> {
    ensure_private_dir(&user.logs)?;
    Ok(ClientLogDir::UserFallback(user.logs.clone(), fallback))
}

fn valid_account_id(account: &str) -> Result<&str> {
    let valid = !account.is_empty()
        && account.len() <= 184
        && account
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-');
    if !valid {
        bail!("the account identifier is not usable as a log folder name")
    }
    Ok(account)
}

fn is_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir())
}

#[cfg(unix)]
fn claim_private_log_dir(path: &Path) -> Result<LogDirClaim> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    match std::fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => crate::machine_log_helper::create_after_refusal(path, error)?,
    }
    let metadata =
        std::fs::symlink_metadata(path).context("could not inspect the per-user log folder")?;
    if !metadata.file_type().is_dir() {
        bail!("refusing the per-user log folder: it is not a directory");
    }
    if metadata.uid() != account_uid()? {
        return Ok(LogDirClaim::Foreign);
    }
    if metadata.mode() & 0o077 != 0 {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .context("could not make the per-user log folder private")?;
    }
    Ok(LogDirClaim::Claimed)
}

#[cfg(target_os = "windows")]
fn claim_private_log_dir(path: &Path) -> Result<LogDirClaim> {
    let created = match std::fs::create_dir(path) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(error) => {
            return Err(error).context("could not create the per-user log folder");
        }
    };
    crate::windows_acl::claim_private_log_directory(path, created)
}

#[cfg(not(any(unix, target_os = "windows")))]
fn claim_private_log_dir(_path: &Path) -> Result<LogDirClaim> {
    bail!("no per-user log folder is defined for this operating system")
}

pub fn migrate_legacy_entry(old: &Path, new: &Path) -> Result<bool> {
    if std::fs::symlink_metadata(new).is_ok() {
        return Ok(false);
    }
    let Ok(metadata) = std::fs::symlink_metadata(old) else {
        return Ok(false);
    };
    let file_type = metadata.file_type();
    if !(file_type.is_file() || file_type.is_dir()) {
        return Ok(false);
    }
    if let Some(parent) = new.parent() {
        std::fs::create_dir_all(parent).context("could not create a storage folder")?;
    }
    match std::fs::rename(old, new) {
        Ok(()) => Ok(true),
        Err(_) if file_type.is_file() => {
            std::fs::copy(old, new).context("could not move a legacy storage file")?;
            std::fs::remove_file(old).context("could not remove a moved legacy storage file")?;
            Ok(true)
        }
        Err(error) => Err(error).context("could not move a legacy storage folder"),
    }
}

pub fn legacy_state_dir(home: &Path) -> PathBuf {
    home.join(".local")
        .join("state")
        .join(crate::managed_paths::MANAGED_DIR_NAME)
}

pub fn legacy_config_dir(home: &Path) -> PathBuf {
    home.join(".config")
        .join(crate::managed_paths::MANAGED_DIR_NAME)
}

#[cfg(test)]
#[path = "layout_tests.rs"]
mod tests;
