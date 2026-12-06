use super::*;
use serde_json::json;

struct Fixture {
    root: std::path::PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-grep-fallback-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("README.md"), "intro\nthe needle is here\n").unwrap();
        std::fs::write(root.join("src").join("lib.rs"), "pub fn needle() {}\n").unwrap();
        std::fs::write(root.join(".gitignore"), "skip.txt\n").unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("skip.txt"), "needle").unwrap();
        Self { root }
    }

    fn ctx(&self) -> ToolContext {
        let dir = self.root.to_string_lossy().into_owned();
        ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.clone(),
            cwd: dir.clone(),
            directory: dir,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn matches_are_found_in_process_with_the_usual_output() {
    let fixture = Fixture::new("basic");
    let result = execute(&json!({ "pattern": "needle" }), &fixture.ctx()).unwrap();
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "grep", "matches": 2, "truncated": false })
    );
    assert!(
        result.output.starts_with("Found 2 matches\n"),
        "{}",
        result.output
    );
    let readme = fixture
        .root
        .join("README.md")
        .to_string_lossy()
        .into_owned();
    assert!(
        result
            .output
            .contains(&format!("{readme}:\n  Line 2: the needle is here")),
        "{}",
        result.output
    );
    assert!(result.output.contains("  Line 1: pub fn needle() {}"));
    assert!(!result.output.contains("skip.txt"));
}

#[test]
fn the_include_glob_limits_the_search() {
    let fixture = Fixture::new("include");
    let result = execute(
        &json!({ "pattern": "needle", "include": "*.rs" }),
        &fixture.ctx(),
    )
    .unwrap();
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "grep", "matches": 1, "truncated": false })
    );
    assert!(result.output.contains("lib.rs:"));
}

#[test]
fn a_path_argument_scopes_the_search() {
    let fixture = Fixture::new("path");
    let result = execute(
        &json!({ "pattern": "needle", "path": "src" }),
        &fixture.ctx(),
    )
    .unwrap();
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "grep", "matches": 1, "truncated": false })
    );
}

#[test]
fn no_matches_and_invalid_patterns_report_no_files_found_like_ripgrep() {
    let fixture = Fixture::new("none");
    for pattern in ["absent-token", "(unclosed"] {
        let result = execute(&json!({ "pattern": pattern }), &fixture.ctx()).unwrap();
        assert_eq!(result.output, "No files found", "{pattern}");
        assert_eq!(
            result.metadata_json(),
            json!({ "kind": "grep", "matches": 0, "truncated": false })
        );
    }
}

#[test]
fn more_than_the_limit_of_matches_is_truncated_with_a_notice() {
    let fixture = Fixture::new("truncate");
    let many = "needle\n".repeat(LIMIT + 5);
    std::fs::write(fixture.root.join("many.txt"), many).unwrap();
    let result = execute(
        &json!({ "pattern": "needle", "include": "many.txt" }),
        &fixture.ctx(),
    )
    .unwrap();
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "grep", "matches": LIMIT, "truncated": true })
    );
    assert!(
        result
            .output
            .contains(&format!("(Showing the first {LIMIT} matches only."))
    );
}

#[test]
fn long_lines_are_clipped_in_the_output() {
    let fixture = Fixture::new("long-line");
    let long = format!("needle{}", "x".repeat(MAX_LINE_LENGTH + 10));
    std::fs::write(fixture.root.join("long.txt"), long).unwrap();
    let result = execute(
        &json!({ "pattern": "needle", "include": "long.txt" }),
        &fixture.ctx(),
    )
    .unwrap();
    assert!(result.output.ends_with("..."), "{}", result.output.len());
}

#[test]
fn a_missing_pattern_is_rejected() {
    let fixture = Fixture::new("no-pattern");
    assert!(execute(&json!({}), &fixture.ctx()).is_err());
}
