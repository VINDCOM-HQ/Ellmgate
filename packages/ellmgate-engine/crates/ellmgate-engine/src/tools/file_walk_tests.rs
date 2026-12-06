use super::*;

struct Fixture {
    root: std::path::PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-ripgrep-fallback-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join(".config")).unwrap();
        std::fs::write(root.join("README.md"), b"readme").unwrap();
        std::fs::write(root.join("src").join("main.rs"), b"fn main() {}").unwrap();
        std::fs::write(root.join(".config").join("hidden.toml"), b"x = 1").unwrap();
        std::fs::write(root.join(".git").join("HEAD"), b"ref").unwrap();
        Self { root }
    }

    fn path(&self) -> String {
        self.root.to_string_lossy().into_owned()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn sorted_forward_slash(files: Vec<String>) -> Vec<String> {
    let mut normalised: Vec<String> = files.iter().map(|file| file.replace('\\', "/")).collect();
    normalised.sort();
    normalised
}

#[test]
fn listing_walks_the_tree_in_process_including_hidden_files() {
    let fixture = Fixture::new("missing-binary");
    let files = files(&fixture.path(), &[]);
    assert_eq!(
        sorted_forward_slash(files),
        vec![".config/hidden.toml", "README.md", "src/main.rs"]
    );
}

#[test]
fn listing_applies_include_globs_like_ripgrep() {
    let fixture = Fixture::new("include-glob");
    let files = files(&fixture.path(), &[String::from("*.rs")]);
    assert_eq!(sorted_forward_slash(files), vec!["src/main.rs"]);
}

#[test]
fn listing_applies_exclude_globs_like_ripgrep() {
    let fixture = Fixture::new("exclude-glob");
    let files = files(&fixture.path(), &[String::from("!src/**")]);
    assert_eq!(
        sorted_forward_slash(files),
        vec![".config/hidden.toml", "README.md"]
    );
}

#[test]
fn listing_returns_nothing_for_a_missing_directory() {
    let missing = std::env::temp_dir().join("ellmgate-ripgrep-fallback-does-not-exist");
    let files = files(&missing.to_string_lossy(), &[]);
    assert!(files.is_empty(), "{files:?}");
}

#[test]
fn listing_reports_an_invalid_glob_as_no_matches() {
    let fixture = Fixture::new("invalid-glob");
    let files = files(&fixture.path(), &[String::from("src/[")]);
    assert!(files.is_empty(), "{files:?}");
}

#[test]
fn listing_stops_at_the_file_limit() {
    let fixture = Fixture::new("limit");
    let listed = walk_files(&fixture.path(), &[], 2, LISTING_DEADLINE);
    assert_eq!(listed.len(), 2);
}

#[test]
fn listing_stops_when_the_deadline_has_passed() {
    let fixture = Fixture::new("deadline");
    assert!(walk_files(&fixture.path(), &[], MAX_LISTED_FILES, Duration::ZERO).is_empty());
}
