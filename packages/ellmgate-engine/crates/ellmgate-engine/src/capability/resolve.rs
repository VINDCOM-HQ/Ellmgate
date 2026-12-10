use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub(crate) type Identity = (u64, Option<SystemTime>, Option<SystemTime>, bool);

pub(crate) fn identity(path: &Path) -> Option<Identity> {
    let metadata = std::fs::metadata(path).ok()?;
    metadata.is_file().then(|| {
        (
            metadata.len(),
            metadata.modified().ok(),
            metadata.created().ok(),
            metadata.permissions().readonly(),
        )
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProgramPin {
    pub name: String,
    pub path: PathBuf,
    pub identity: Option<Identity>,
}

impl ProgramPin {
    pub(crate) fn still_holds(&self, search_path: &OsString) -> bool {
        match (located(&self.name, search_path), &self.identity) {
            (None, None) => self.path.as_os_str().is_empty(),
            (Some(found), Some(pinned)) => {
                found == self.path && identity(&found).as_ref() == Some(pinned)
            }
            _ => false,
        }
    }
}

pub(crate) fn located(name: &str, search_path: &OsString) -> Option<PathBuf> {
    let found = crate::tools::trusted_program::find_in(name, search_path)?;
    dunce::canonicalize(&found).ok()
}

fn unix_roots() -> Vec<PathBuf> {
    [
        "/bin",
        "/sbin",
        "/usr/bin",
        "/usr/sbin",
        "/usr/libexec",
        "/usr/lib/git-core",
        "/usr/local/bin",
        "/usr/local/sbin",
        "/usr/local/Cellar",
        "/opt/homebrew/Cellar",
        "/home/linuxbrew/.linuxbrew/Cellar",
        "/nix/store",
        "/run/current-system/sw",
        "/System",
        "/Library/Apple",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect()
}

fn windows_roots() -> Vec<PathBuf> {
    let from_env = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut roots: Vec<PathBuf> = [
        "SystemRoot",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
    ]
    .into_iter()
    .filter_map(from_env)
    .collect();
    if let Some(data) = from_env("ProgramData") {
        roots.push(data.join("chocolatey"));
    }
    roots
}

pub(crate) fn trusted_roots() -> Vec<PathBuf> {
    let roots = if cfg!(target_os = "windows") {
        windows_roots()
    } else {
        unix_roots()
    };
    roots
        .into_iter()
        .filter(|root| root.is_absolute())
        .map(|root| dunce::canonicalize(&root).unwrap_or(root))
        .collect()
}

fn comparable(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    if cfg!(target_os = "windows") {
        text.to_lowercase()
    } else {
        text
    }
}

pub(crate) fn under_root(path: &Path, roots: &[PathBuf]) -> bool {
    let candidate = comparable(path);
    roots.iter().any(|root| {
        let root = comparable(root);
        let root = root.trim_end_matches('/');
        candidate
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
    })
}

pub(crate) fn search_path() -> OsString {
    std::env::var_os("PATH").unwrap_or_default()
}
