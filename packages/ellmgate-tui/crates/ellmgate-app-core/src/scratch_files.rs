use std::path::PathBuf;

use ellmgate_local_storage::scratch_file::{self, ScratchFile};

#[cfg(not(test))]
pub fn private_tmp_dir() -> PathBuf {
    ellmgate_local_storage::layout::user_tmp_dir().unwrap_or_else(|_| std::env::temp_dir())
}

#[cfg(test)]
pub fn private_tmp_dir() -> PathBuf {
    std::env::temp_dir()
}

pub fn new_scratch_path(stem: &str, extension: &str) -> Option<PathBuf> {
    scratch_file::random_name(&name_part(stem), extension)
        .ok()
        .map(|name| private_tmp_dir().join(name))
}

pub fn create_scratch(stem: &str, extension: &str) -> Option<ScratchFile> {
    scratch_file::create_in(&private_tmp_dir(), &name_part(stem), extension).ok()
}

fn name_part(stem: &str) -> String {
    stem.chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
        .take(64)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_paths_are_random_and_keep_to_safe_name_characters() {
        let first = new_scratch_path("ellmgate-ses_1/../x", "md").unwrap_or_default();
        let second = new_scratch_path("ellmgate-ses_1/../x", "md").unwrap_or_default();
        assert_ne!(first, second);
        assert_eq!(first.parent(), Some(private_tmp_dir().as_path()));
        let name = first
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        assert!(name.starts_with("ellmgate-ses_1x-"), "{name}");
        assert!(name.ends_with(".md"));
        assert_eq!(name.len(), "ellmgate-ses_1x-".len() + 32 + ".md".len());
    }

    #[test]
    fn a_scratch_file_is_created_new() {
        let created = create_scratch("ellmgate-clip", "png");
        let path = created.map(|scratch| scratch.path).unwrap_or_default();
        assert!(path.is_file());
        let _ = std::fs::remove_file(path);
    }
}
