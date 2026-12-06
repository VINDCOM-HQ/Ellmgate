use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

fn overrides() -> &'static Mutex<HashMap<String, String>> {
    static OVERRIDES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    OVERRIDES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn get(session_id: &str, default_dir: &str) -> String {
    overrides()
        .lock()
        .ok()
        .and_then(|map| map.get(session_id).cloned())
        .unwrap_or_else(|| default_dir.to_string())
}

fn expand_home(raw_path: &str) -> String {
    let Some(rest) = raw_path.strip_prefix('~') else {
        return raw_path.to_string();
    };
    let home = crate::config::home();
    format!("{home}{rest}")
}

fn resolve(current_cwd: &str, raw_path: &str) -> String {
    let expanded = expand_home(raw_path);
    let candidate = Path::new(&expanded);
    if candidate.is_absolute() {
        expanded
    } else {
        Path::new(current_cwd)
            .join(candidate)
            .to_string_lossy()
            .into_owned()
    }
}

fn usable_root(root: &str) -> Option<std::path::PathBuf> {
    let canonical = dunce::canonicalize(root).ok()?;
    (canonical.parent().is_some()).then_some(canonical)
}

pub fn is_within_roots(path: &str, roots: &[&str]) -> bool {
    let Ok(canonical) = dunce::canonicalize(path) else {
        return false;
    };
    roots
        .iter()
        .filter_map(|root| usable_root(root))
        .any(|root| canonical.starts_with(&root))
}

pub fn adopt_within(
    session_id: &str,
    current_cwd: &str,
    raw_path: &str,
    roots: &[&str],
) -> anyhow::Result<String> {
    let resolved = resolve(current_cwd, raw_path);
    if !is_within_roots(&resolved, roots) {
        tracing::warn!(
            session_id,
            "refused to move the session working directory outside the project"
        );
        return Err(anyhow::anyhow!(
            "the shell moved outside the project, so the session working directory was not changed"
        ));
    }
    set(session_id, current_cwd, raw_path)
}

pub fn set(session_id: &str, current_cwd: &str, raw_path: &str) -> anyhow::Result<String> {
    let resolved = resolve(current_cwd, raw_path);
    if !Path::new(&resolved).is_dir() {
        return Err(anyhow::anyhow!("Not a directory: {resolved}"));
    }
    let mut map = overrides()
        .lock()
        .map_err(|_| anyhow::anyhow!("session cwd lock poisoned"))?;
    map.insert(session_id.to_string(), resolved.clone());
    Ok(resolved)
}

pub fn reset(session_id: &str) {
    if let Ok(mut map) = overrides().lock() {
        map.remove(session_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_falls_back_to_the_default_when_no_override_is_set() {
        let session_id = "get-default-test";
        reset(session_id);
        assert_eq!(get(session_id, "/tmp"), "/tmp");
    }

    #[test]
    fn set_persists_an_absolute_target_and_get_returns_it() {
        let session_id = "get-set-absolute-test";
        reset(session_id);
        let dir = std::env::temp_dir();
        let dir_str = dir.to_string_lossy().into_owned();
        let resolved = set(session_id, "/unused", &dir_str).unwrap();
        assert_eq!(resolved, dir_str);
        assert_eq!(get(session_id, "/tmp"), dir_str);
        reset(session_id);
    }

    #[test]
    fn set_resolves_a_relative_target_against_the_current_cwd() {
        let session_id = "set-relative-test";
        reset(session_id);
        let parent = std::env::temp_dir();
        let child = parent.join(format!("ellmgate-cwd-test-{session_id}"));
        let _ = std::fs::create_dir_all(&child);
        let parent_str = parent.to_string_lossy().into_owned();
        let child_name = child.file_name().unwrap().to_string_lossy().into_owned();
        let resolved = set(session_id, &parent_str, &child_name).unwrap();
        assert_eq!(resolved, child.to_string_lossy());
        let _ = std::fs::remove_dir(&child);
        reset(session_id);
    }

    #[test]
    fn set_rejects_a_path_that_is_not_a_directory() {
        let session_id = "set-rejects-file-test";
        reset(session_id);
        let file = std::env::temp_dir().join(format!("ellmgate-cwd-test-file-{session_id}"));
        let _ = std::fs::write(&file, b"x");
        let file_str = file.to_string_lossy().into_owned();
        let result = set(session_id, "/unused", &file_str);
        assert!(result.is_err());
        assert_eq!(get(session_id, "/tmp"), "/tmp");
        let _ = std::fs::remove_file(&file);
        reset(session_id);
    }

    #[test]
    fn set_expands_a_leading_tilde_against_home() {
        let session_id = "set-tilde-test";
        reset(session_id);
        let home = std::env::var("HOME").unwrap_or_default();
        if home.is_empty() {
            reset(session_id);
            return;
        }
        let resolved = set(session_id, "/unused", "~").unwrap();
        assert_eq!(resolved, home);
        reset(session_id);
    }

    #[test]
    fn separate_sessions_do_not_share_an_override() {
        let a = "separate-session-a";
        let b = "separate-session-b";
        reset(a);
        reset(b);
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        set(a, "/unused", &dir).unwrap();
        assert_eq!(get(a, "/default"), dir);
        assert_eq!(get(b, "/default"), "/default");
        reset(a);
    }

    fn scratch(label: &str) -> (ellmgate_safe_remove::ScratchDir, std::path::PathBuf) {
        let dir =
            ellmgate_safe_remove::ScratchDir::new(&format!("ellmgate-cwd-adopt-{label}")).unwrap();
        std::fs::create_dir_all(dir.path().join("inner")).unwrap();
        let path = dunce::simplified(dir.path()).to_path_buf();
        (dir, path)
    }

    #[test]
    fn a_directory_inside_the_project_is_adopted() {
        let session_id = "adopt-inside";
        reset(session_id);
        let (_scratch, project) = scratch("inside");
        let project_str = project.to_string_lossy().into_owned();
        let adopted = adopt_within(session_id, &project_str, "inner", &[&project_str]).unwrap();
        assert_eq!(dunce::canonicalize(adopted).unwrap(), project.join("inner"));
        reset(session_id);
    }

    #[test]
    fn a_directory_outside_the_project_is_refused_and_the_session_stays_put() {
        let session_id = "adopt-outside";
        reset(session_id);
        let (_scratch, project) = scratch("outside-project");
        let project_str = project.to_string_lossy().into_owned();
        let outside = std::env::temp_dir().to_string_lossy().into_owned();
        assert!(adopt_within(session_id, &project_str, &outside, &[&project_str]).is_err());
        assert_eq!(get(session_id, "unchanged"), "unchanged");
    }

    #[test]
    fn a_dot_dot_escape_from_the_project_is_refused() {
        let session_id = "adopt-dotdot";
        reset(session_id);
        let (_scratch, project) = scratch("dotdot");
        let inner = project.join("inner").to_string_lossy().into_owned();
        let project_str = project.to_string_lossy().into_owned();
        assert!(adopt_within(session_id, &inner, "../..", &[&project_str]).is_err());
        assert_eq!(get(session_id, "unchanged"), "unchanged");
    }

    #[test]
    fn a_filesystem_root_is_never_accepted_as_a_project_root() {
        let root = if cfg!(target_os = "windows") {
            "C:\\"
        } else {
            "/"
        };
        let temp = std::env::temp_dir().to_string_lossy().into_owned();
        assert!(!is_within_roots(&temp, &[root]));
    }
}
