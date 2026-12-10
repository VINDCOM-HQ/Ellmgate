use std::path::{Path, PathBuf};

const GLOBAL: &str = "global";

pub fn resolve_project_id(directory: &str) -> String {
    if directory.is_empty() {
        return String::from(GLOBAL);
    }
    let Some(git_path) = find_git(Path::new(directory)) else {
        return String::from(GLOBAL);
    };
    let cache = crate::project_id_cache::IdCache::for_marker(&git_path);
    if let Some(cached) = cache
        .as_ref()
        .and_then(crate::project_id_cache::IdCache::read)
    {
        return cached;
    }
    let Some(root) =
        root_commit(directory).filter(|root| crate::ids::IdKind::Project.accepts(root))
    else {
        return String::from(GLOBAL);
    };
    if let Some(cache) = &cache {
        cache.write(&root);
    }
    root
}

pub(crate) async fn warm_project_id(directory: &str) {
    if directory.is_empty() {
        return;
    }
    let owned = directory.to_string();
    let _ = crate::blocking::spawn_blocking(move || resolve_project_id(&owned)).await;
}

pub(crate) async fn worktree_off_runtime(directory: &str) -> String {
    let owned = directory.to_string();
    crate::blocking::spawn_blocking(move || worktree(&owned))
        .await
        .unwrap_or_else(|_| directory.to_string())
}

pub fn is_git(directory: &str) -> bool {
    !directory.is_empty() && find_git(Path::new(directory)).is_some()
}

fn find_git(start: &Path) -> Option<PathBuf> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let candidate = dir.join(".git");
        if candidate.exists() {
            return Some(candidate);
        }
        current = dir.parent();
    }
    None
}

pub fn worktree(directory: &str) -> String {
    if directory.is_empty() {
        return directory.to_string();
    }
    let output = crate::tools::trusted_program::git_command().and_then(|mut program| {
        program
            .args(["rev-parse", "--show-toplevel"])
            .current_dir(directory)
            .output()
    });
    if let Ok(out) = output
        && out.status.success()
        && let Ok(text) = String::from_utf8(out.stdout)
    {
        let top = text.trim();
        if !top.is_empty()
            && let Some(native) = crate::git_path::native(top)
        {
            return native;
        }
    }
    directory.to_string()
}

fn comparable_path(path: &str, case_insensitive: bool) -> String {
    let unified = if case_insensitive {
        path.replace('\\', "/").to_lowercase()
    } else {
        path.to_string()
    };
    let trimmed = unified.trim_end_matches('/');
    if trimmed.is_empty() {
        String::from("/")
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn is_root_or_home_with(directory: &str, home: &str, case_insensitive: bool) -> bool {
    if directory.trim().is_empty() {
        return true;
    }
    let candidate = comparable_path(directory, case_insensitive);
    if candidate == "/" || Path::new(&candidate).parent().is_none() {
        return true;
    }
    let drive_root = case_insensitive
        && candidate.len() == 2
        && candidate.as_bytes()[0].is_ascii_alphabetic()
        && candidate.as_bytes()[1] == b':';
    if drive_root {
        return true;
    }
    !home.trim().is_empty() && candidate == comparable_path(home, case_insensitive)
}

pub fn is_root_or_home(directory: &str) -> bool {
    let case_insensitive = cfg!(windows);
    let home = crate::config::home();
    if is_root_or_home_with(directory, &home, case_insensitive) {
        return true;
    }
    let canonical = |value: &str| {
        dunce::canonicalize(value)
            .ok()
            .map(|path| path.to_string_lossy().into_owned())
    };
    match (canonical(directory), canonical(&home)) {
        (Some(directory), Some(home)) => is_root_or_home_with(&directory, &home, case_insensitive),
        (Some(directory), None) => is_root_or_home_with(&directory, "", case_insensitive),
        _ => false,
    }
}

fn root_commit(directory: &str) -> Option<String> {
    let output = crate::tools::trusted_program::git_command()
        .and_then(|mut program| {
            program
                .args(["rev-list", "--max-parents=0", "HEAD"])
                .current_dir(directory)
                .output()
        })
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let first = text.lines().next()?.trim();
    if first.is_empty() {
        None
    } else {
        Some(first.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_git_directory_resolves_to_global() {
        assert_eq!(resolve_project_id(""), "global");
        assert_eq!(resolve_project_id("/nonexistent/path/xyz"), "global");
    }

    #[test]
    fn a_planted_cache_that_is_not_a_project_id_is_ignored() {
        let scratch = ellmgate_safe_remove::ScratchDir::new("project-id-cache")
            .unwrap_or_else(|error| panic!("{error}"));
        let repo = scratch.path().join("repo");
        let git = repo.join(".git");
        std::fs::create_dir_all(&git).unwrap_or_else(|error| panic!("{error}"));
        let directory = repo.to_string_lossy().into_owned();
        for planted in [
            "../../escape",
            "..\\..\\escape",
            "CON",
            "a/b",
            "line\nbreak",
            "\u{0455}lobal",
            "0123456789ABCDEF0123456789abcdef01234567",
        ] {
            std::fs::write(git.join("ellmgate"), planted).unwrap_or_else(|error| panic!("{error}"));
            assert_eq!(resolve_project_id(&directory), "global", "{planted:?}");
        }
        for kept in ["global", "0123456789abcdef0123456789abcdef01234567"] {
            std::fs::write(git.join("ellmgate"), format!("{kept}\n"))
                .unwrap_or_else(|error| panic!("{error}"));
            assert_eq!(resolve_project_id(&directory), kept);
        }
    }

    #[test]
    fn root_and_home_are_recognised_on_posix() {
        assert!(is_root_or_home_with("", "/home/ann", false));
        assert!(is_root_or_home_with("/", "/home/ann", false));
        assert!(is_root_or_home_with("/home/ann/", "/home/ann", false));
        assert!(!is_root_or_home_with("/home/ann/repo", "/home/ann", false));
        assert!(!is_root_or_home_with("/home/Ann", "/home/ann", false));
    }

    #[test]
    fn drive_roots_and_home_are_recognised_case_insensitively_on_windows() {
        assert!(is_root_or_home_with("C:\\", "C:\\Users\\Ann", true));
        assert!(is_root_or_home_with("d:/", "C:\\Users\\Ann", true));
        assert!(is_root_or_home_with(
            "c:\\users\\ann\\",
            "C:\\Users\\Ann",
            true
        ));
        assert!(!is_root_or_home_with(
            "C:\\Users\\Ann\\repo",
            "C:\\Users\\Ann",
            true
        ));
    }
}

#[cfg(test)]
#[path = "project_worktree_tests.rs"]
mod worktree_tests;
