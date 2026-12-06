pub(crate) const PRINT_WORKING_DIRECTORY: &str = if cfg!(target_os = "windows") {
    "pwd -W"
} else {
    "pwd"
};

pub(crate) fn quoted(path: &str) -> String {
    format!("'{path}'")
}

fn canonical_dir(reported: &str, context: &str) -> std::path::PathBuf {
    let native = super::native_path_from_shell(reported.trim());
    std::fs::canonicalize(&native)
        .unwrap_or_else(|error| panic!("{context}: {reported:?} is not a directory: {error}"))
}

pub(crate) fn assert_same_dir(reported: &str, expected: &str, context: &str) {
    assert_eq!(
        canonical_dir(reported, context),
        canonical_dir(expected, context),
        "{context}"
    );
}

pub(crate) fn assert_native_same_dir(reported: &str, expected: &str, context: &str) {
    assert!(
        std::path::Path::new(reported).is_absolute(),
        "{context}: the recorded cwd must be a native absolute path, got {reported:?}"
    );
    assert_same_dir(reported, expected, context);
}

fn windows_git_bash() -> Option<String> {
    let program_files = std::env::var_os("ProgramFiles")?;
    let candidate = std::path::Path::new(&program_files)
        .join("Git")
        .join("bin")
        .join("bash.exe");
    candidate
        .is_file()
        .then(|| candidate.to_string_lossy().into_owned())
}

pub(crate) fn bash_shell() -> String {
    let from_env = std::env::var("SHELL")
        .ok()
        .filter(|shell| super::shell_name(shell) == "bash")
        .and_then(|shell| crate::tools::trusted_program::shell_program(&shell).ok());
    let found = from_env.or_else(|| {
        if cfg!(target_os = "windows") {
            windows_git_bash()
        } else {
            crate::tools::trusted_program::find("bash")
                .map(|path| path.to_string_lossy().into_owned())
        }
    });
    found.unwrap_or_else(|| {
        panic!(
            "these tests need bash: install Git for Windows (Git Bash) on Windows or bash elsewhere, or point SHELL at it"
        )
    })
}

pub(crate) fn posix_shells() -> Vec<String> {
    let mut shells = vec![bash_shell()];
    if !cfg!(target_os = "windows") {
        shells.push(String::from("/bin/sh"));
    }
    shells
}

pub(crate) struct SandboxFree {
    _managed: crate::enrollment::console::ManagedDirScope,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl SandboxFree {
    pub(crate) fn new() -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let empty = std::env::temp_dir().join(format!(
            "ellmgate-shell-test-unmanaged-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&empty);
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&empty);
        Self {
            _managed: managed_scope,
            _lock: lock,
        }
    }
}
