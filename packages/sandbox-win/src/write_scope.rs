use std::path::{Path, PathBuf};

pub const CAPABILITY_PREFIX: &str = "ellmgate.sandbox.write:";

pub fn normalised_key(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    let trimmed = text.strip_prefix(r"\\?\").unwrap_or(&text);
    let without_trailing = if trimmed.len() > 3 {
        trimmed.trim_end_matches('\\')
    } else {
        trimmed
    };
    without_trailing.to_lowercase()
}

pub fn capability_name(path: &Path) -> String {
    format!("{CAPABILITY_PREFIX}{}", normalised_key(path))
}

pub fn writable_roots(workspace: &Path, state_dir: &Path, allow_paths: &[PathBuf]) -> Vec<PathBuf> {
    let candidates = std::iter::once(workspace)
        .chain(std::iter::once(state_dir))
        .chain(allow_paths.iter().map(PathBuf::as_path));
    candidates.fold(Vec::new(), |roots: Vec<PathBuf>, candidate| {
        let key = normalised_key(candidate);
        if roots.iter().any(|root| normalised_key(root) == key) {
            roots
        } else {
            roots
                .into_iter()
                .chain(std::iter::once(candidate.to_path_buf()))
                .collect()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_capability_name_ignores_case_separators_and_a_trailing_separator() {
        assert_eq!(
            capability_name(Path::new(r"C:\Work\Repo\")),
            capability_name(Path::new("c:/work/repo"))
        );
        assert_eq!(
            capability_name(Path::new(r"\\?\C:\Work\Repo")),
            capability_name(Path::new(r"C:\Work\Repo"))
        );
    }

    #[test]
    fn each_folder_gets_its_own_capability_name() {
        assert_ne!(
            capability_name(Path::new(r"C:\Work\Repo")),
            capability_name(Path::new(r"C:\Work\Other"))
        );
        assert_ne!(
            capability_name(Path::new(r"C:\Work\Repo")),
            capability_name(Path::new(r"C:\Work"))
        );
        assert!(capability_name(Path::new(r"C:\Work")).starts_with(CAPABILITY_PREFIX));
    }

    #[test]
    fn a_drive_root_keeps_its_separator() {
        assert_eq!(normalised_key(Path::new(r"D:\")), r"d:\");
    }

    #[test]
    fn writable_roots_are_the_workspace_state_folder_and_allowed_paths_without_duplicates() {
        let roots = writable_roots(
            Path::new(r"C:\ws"),
            Path::new(r"C:\state"),
            &[
                PathBuf::from(r"C:\WS"),
                PathBuf::from(r"D:\cache"),
                PathBuf::from(r"d:\cache\"),
            ],
        );
        assert_eq!(
            roots,
            vec![
                PathBuf::from(r"C:\ws"),
                PathBuf::from(r"C:\state"),
                PathBuf::from(r"D:\cache"),
            ]
        );
    }
}
