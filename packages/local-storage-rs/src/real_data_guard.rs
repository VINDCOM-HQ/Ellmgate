use std::path::{Component, Path, PathBuf};

pub const REAL_DATA_IN_TEST: &str = "a test reached the real per-user Ellmgate data folder; tests must use a temporary root and a test key source";

pub fn real_user_data_roots() -> Vec<PathBuf> {
    let found = [
        crate::managed_paths::user_data_dir(),
        crate::managed_paths::user_dir(),
    ];
    let mut roots: Vec<PathBuf> = found.into_iter().flatten().collect();
    roots.dedup();
    roots
}

pub fn is_real_user_data(path: &Path) -> bool {
    is_within_any(path, &real_user_data_roots())
}

pub(crate) fn is_within_any(path: &Path, roots: &[PathBuf]) -> bool {
    let candidate = comparable(path);
    roots
        .iter()
        .map(|root| comparable(root))
        .any(|root| candidate.starts_with(&root))
}

pub fn assert_not_real_user_data(path: &Path) {
    assert!(!is_real_user_data(path), "{REAL_DATA_IN_TEST}");
}

fn comparable(path: &Path) -> PathBuf {
    let resolved = resolve_existing_prefix(path);
    if cfg!(target_os = "windows") {
        PathBuf::from(
            resolved
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_lowercase(),
        )
    } else {
        resolved
    }
}

fn resolve_existing_prefix(path: &Path) -> PathBuf {
    let mut remainder = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        if let Ok(canonical) = current.canonicalize() {
            return remainder
                .iter()
                .rev()
                .fold(canonical, |joined, part: &std::ffi::OsString| {
                    joined.join(part)
                });
        }
        let Some(name) = current.file_name().map(std::ffi::OsStr::to_os_string) else {
            return normalised(path);
        };
        remainder.push(name);
        if !current.pop() {
            return normalised(path);
        }
    }
}

fn normalised(path: &Path) -> PathBuf {
    path.components()
        .filter(|component| !matches!(component, Component::CurDir))
        .collect()
}

#[cfg(test)]
#[path = "real_data_guard_tests.rs"]
mod tests;
