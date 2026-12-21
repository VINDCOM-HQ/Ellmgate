use std::path::{Path, PathBuf};

pub(crate) fn isolation_error(base: &Path) -> Option<String> {
    crate::project::is_git(&base.to_string_lossy()).then(|| {
        format!(
            "refusing to create test fixtures under {}: it is inside a git working tree, so a fixture could write into that repository; point TMP/TEMP at a directory outside any repository",
            base.display()
        )
    })
}

#[cfg(test)]
pub(crate) fn physical_temp_dir() -> PathBuf {
    dunce::canonicalize(std::env::temp_dir()).expect("resolve temporary directory")
}

pub(crate) fn isolated_dir(tag: &str) -> PathBuf {
    let base = physical_temp_dir();
    if let Some(error) = isolation_error(&base) {
        panic!("{error}");
    }
    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce).expect("random fixture nonce");
    let path = base.join(format!(
        "ellmgate-{tag}-{}-{}",
        std::process::id(),
        hex::encode(nonce)
    ));
    std::fs::create_dir_all(&path).expect("create isolated fixture dir");
    path
}

pub(crate) fn engine_checkout_root() -> Option<PathBuf> {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .ancestors()
        .find(|dir| dir.join(".git").exists())
        .map(Path::to_path_buf)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct FileSnapshot(Option<Vec<u8>>);

impl FileSnapshot {
    pub(crate) fn take(path: &Path) -> Self {
        Self(std::fs::read(path).ok())
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    struct Cleanup(PathBuf);

    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_fresh_isolated_dir_is_outside_any_git_working_tree() {
        let dir = Cleanup(isolated_dir("guard-fresh"));
        assert_eq!(dir.0, dunce::canonicalize(&dir.0).unwrap());
        assert!(isolation_error(&dir.0).is_none());
        assert!(!crate::project::is_git(&dir.0.to_string_lossy()));
    }

    #[test]
    fn a_base_inside_a_git_working_tree_is_refused() {
        let outer = Cleanup(isolated_dir("guard-outer"));
        let status = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&outer.0)
            .status()
            .expect("git init");
        assert!(status.success());
        let nested_tmp = outer.0.join("tmp").join("deeper");
        std::fs::create_dir_all(&nested_tmp).expect("nested tmp");
        let error = isolation_error(&nested_tmp).expect("refusal");
        assert!(error.contains("inside a git working tree"));
    }

    #[test]
    fn the_engine_checkout_root_is_found_from_the_manifest() {
        let root = engine_checkout_root().expect("checkout root");
        assert!(root.join(".git").exists());
        assert!(PathBuf::from(env!("CARGO_MANIFEST_DIR")).starts_with(&root));
    }

    #[test]
    fn snapshots_compare_file_bytes_and_absence() {
        let dir = Cleanup(isolated_dir("guard-snapshot"));
        let file = dir.0.join("AGENTS.md");
        let absent = FileSnapshot::take(&file);
        std::fs::write(&file, "x").expect("write");
        assert_ne!(absent, FileSnapshot::take(&file));
        assert_eq!(FileSnapshot::take(&file), FileSnapshot::take(&file));
    }
}
