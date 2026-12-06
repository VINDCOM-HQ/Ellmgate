use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

static PROCESS_STATE: Mutex<()> = Mutex::new(());

pub(crate) fn serial() -> MutexGuard<'static, ()> {
    PROCESS_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) struct WorkingDirectory {
    previous: PathBuf,
}

impl WorkingDirectory {
    pub(crate) fn enter(dir: &Path) -> Self {
        let previous = std::env::current_dir().expect("current dir");
        std::env::set_current_dir(dir).expect("enter dir");
        Self { previous }
    }
}

impl Drop for WorkingDirectory {
    fn drop(&mut self) {
        let _ = std::env::set_current_dir(&self.previous);
    }
}

pub(crate) fn plant(dir: &Path) -> PathBuf {
    let victim = dir.join("victim.txt");
    std::fs::write(&victim, b"must survive").expect("plant victim");
    victim
}

#[cfg(windows)]
pub(crate) fn link_dir(link: &Path, target: &Path) -> bool {
    std::process::Command::new("cmd")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(unix)]
pub(crate) fn link_dir(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

pub(crate) fn unlink_dir(link: &Path) {
    let _ = std::fs::remove_dir(link).or_else(|_| std::fs::remove_file(link));
}

pub(crate) struct EnvVars {
    previous: Vec<(&'static str, Option<std::ffi::OsString>)>,
}

impl EnvVars {
    pub(crate) fn set(pairs: &[(&'static str, &Path)]) -> Self {
        let previous = pairs
            .iter()
            .map(|(name, _)| (*name, std::env::var_os(name)))
            .collect();
        for (name, value) in pairs {
            unsafe { std::env::set_var(name, value) };
        }
        Self { previous }
    }
}

impl Drop for EnvVars {
    fn drop(&mut self) {
        for (name, value) in &self.previous {
            match value {
                Some(value) => unsafe { std::env::set_var(name, value) },
                None => unsafe { std::env::remove_var(name) },
            }
        }
    }
}
