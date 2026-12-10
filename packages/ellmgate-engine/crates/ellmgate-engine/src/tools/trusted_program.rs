use std::ffi::OsString;
use std::path::{Path, PathBuf};

fn absolute_entries(search_path: &OsString) -> Vec<PathBuf> {
    std::env::split_paths(search_path)
        .filter(|entry| entry.is_absolute())
        .collect()
}

fn neutral_directory(entries: &[PathBuf]) -> PathBuf {
    entries
        .first()
        .cloned()
        .unwrap_or_else(|| PathBuf::from(std::path::MAIN_SEPARATOR.to_string()))
}

pub fn find_in(name: &str, search_path: &OsString) -> Option<PathBuf> {
    let candidate = Path::new(name);
    if candidate.is_absolute() {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }
    if candidate.components().count() != 1 {
        return None;
    }
    let entries = absolute_entries(search_path);
    if entries.is_empty() {
        return None;
    }
    let joined = std::env::join_paths(&entries).ok()?;
    which::which_in(name, Some(joined), neutral_directory(&entries))
        .ok()
        .filter(|found| found.is_absolute())
}

pub fn find(name: &str) -> Option<PathBuf> {
    find_in(name, &std::env::var_os("PATH").unwrap_or_default())
}

fn windows_system_directory() -> Option<PathBuf> {
    std::env::var_os("SystemRoot")
        .or_else(|| std::env::var_os("windir"))
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .map(|root| root.join("System32"))
}

fn windows_builtin_shell(name: &str) -> Option<PathBuf> {
    let system = windows_system_directory()?;
    match name {
        "cmd" => Some(system.join("cmd.exe")),
        "powershell" => Some(
            system
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe"),
        ),
        _ => None,
    }
}

pub fn shell_program(shell: &str) -> anyhow::Result<String> {
    let name = crate::shell_cwd_probe::shell_name(shell);
    let builtin = if cfg!(target_os = "windows") && !Path::new(shell).is_absolute() {
        windows_builtin_shell(&name)
    } else {
        None
    };
    builtin
        .filter(|path| path.is_file())
        .or_else(|| find(shell))
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Shell {name:?} was not found as an absolute path or in an absolute PATH entry"
            )
        })
}

fn not_found(name: &str) -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::NotFound,
        format!("{name} was not found in an absolute PATH entry"),
    )
}

pub fn command(name: &str) -> std::io::Result<std::process::Command> {
    find(name)
        .map(std::process::Command::new)
        .ok_or_else(|| not_found(name))
}

const POSIX_RUNTIME_LIBRARIES: [&str; 3] = ["msys-2.0.dll", "msys-1.0.dll", "cygwin1.dll"];

fn posix_flavoured(program: &Path) -> bool {
    program.parent().is_some_and(|directory| {
        POSIX_RUNTIME_LIBRARIES
            .iter()
            .any(|library| directory.join(library).is_file())
    })
}

pub(crate) fn git_program_in(search_path: &OsString, windows: bool) -> Option<PathBuf> {
    if !windows {
        return find_in("git", search_path);
    }
    let candidates: Vec<PathBuf> = absolute_entries(search_path)
        .into_iter()
        .filter_map(|entry| find_in("git", &entry.into_os_string()))
        .collect();
    candidates
        .iter()
        .find(|candidate| !posix_flavoured(candidate))
        .or_else(|| candidates.first())
        .cloned()
}

#[cfg(test)]
mod git_scope {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};

    thread_local! {
        static SCOPED_GIT: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    pub(crate) struct GitProgramScope {
        previous: Option<PathBuf>,
    }

    impl GitProgramScope {
        pub(crate) fn enter(program: &Path) -> Self {
            let previous = SCOPED_GIT.with(|cell| cell.replace(Some(program.to_path_buf())));
            Self { previous }
        }
    }

    impl Drop for GitProgramScope {
        fn drop(&mut self) {
            let previous = self.previous.take();
            SCOPED_GIT.with(|cell| cell.replace(previous));
        }
    }

    pub(super) fn current() -> Option<PathBuf> {
        SCOPED_GIT.with(|cell| cell.borrow().clone())
    }

    pub(crate) fn carried<F, T>(work: F) -> impl FnOnce() -> T + Send + 'static
    where
        F: FnOnce() -> T + Send + 'static,
    {
        let scoped = current();
        move || {
            let _scope = scoped.as_deref().map(GitProgramScope::enter);
            work()
        }
    }
}

#[cfg(test)]
pub(crate) use git_scope::{GitProgramScope, carried};

fn git_program() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(program) = git_scope::current() {
        return Some(program);
    }
    git_program_in(
        &std::env::var_os("PATH").unwrap_or_default(),
        cfg!(target_os = "windows"),
    )
}

fn disabled_hooks_path() -> &'static str {
    if cfg!(target_os = "windows") {
        "NUL"
    } else {
        "/dev/null"
    }
}

pub fn git_command() -> std::io::Result<std::process::Command> {
    let mut git = git_program()
        .map(std::process::Command::new)
        .ok_or_else(|| not_found("git"))?;
    git.args([
        "-c",
        "core.fsmonitor=false",
        "-c",
        &format!("core.hooksPath={}", disabled_hooks_path()),
        "-c",
        "protocol.file.allow=user",
    ]);
    for (key, _) in std::env::vars_os() {
        if crate::tools::shell_invocation::is_engine_internal(&key.to_string_lossy()) {
            git.env_remove(key);
        }
    }
    Ok(git)
}

#[cfg(test)]
#[path = "trusted_program_tests.rs"]
mod tests;
