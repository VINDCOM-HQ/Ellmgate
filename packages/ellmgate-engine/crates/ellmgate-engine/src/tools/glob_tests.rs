use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use ellmgate_safe_remove::ScratchDir;

use super::*;

fn bench(label: &str) -> (ScratchDir, PathBuf) {
    let scratch = ScratchDir::new(&format!("ellmgate-glob-{label}"))
        .unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    (scratch, root)
}

fn put(root: &Path, relative: &str, age_secs: u64) {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap_or_else(|error| panic!("{error}"));
    }
    std::fs::write(&path, "x").unwrap_or_else(|error| panic!("{error}"));
    let stamp = SystemTime::now() - Duration::from_secs(age_secs);
    std::fs::File::options()
        .write(true)
        .open(&path)
        .and_then(|file| file.set_modified(stamp))
        .unwrap_or_else(|error| panic!("{error}"));
}

fn context(cwd: &Path) -> ToolContext {
    let cwd = cwd.to_string_lossy().into_owned();
    ToolContext {
        session_id: String::from("ses_test"),
        message_id: String::from("msg_test"),
        worktree: cwd.clone(),
        cwd: cwd.clone(),
        directory: cwd,
    }
}

fn run(cwd: &Path, args: Value) -> ToolResult {
    execute(&args, &context(cwd)).unwrap_or_else(|error| panic!("{error}"))
}

#[test]
fn matches_are_listed_newest_first_relative_to_the_working_directory() {
    let (_scratch, root) = bench("order");
    put(&root, "src/old.rs", 3_000);
    put(&root, "src/new.rs", 10);
    put(&root, "src/mid.rs", 600);
    put(&root, "notes.md", 5);
    let result = run(&root, json!({ "pattern": "**/*.rs" }));
    assert_eq!(result.output, "src/new.rs\nsrc/mid.rs\nsrc/old.rs");
    assert_eq!(result.metadata_json()["count"], json!(3));
    assert_eq!(result.metadata_json()["truncated"], json!(false));
}

#[test]
fn paths_outside_the_working_directory_stay_absolute() {
    let (_scratch, root) = bench("outside");
    put(&root, "lib/a.rs", 1);
    let cwd = root.join("app");
    std::fs::create_dir_all(&cwd).unwrap_or_else(|error| panic!("{error}"));
    let lib = root.join("lib").to_string_lossy().into_owned();
    let result = run(&cwd, json!({ "pattern": "*.rs", "path": lib }));
    let expected = root
        .join("lib")
        .join("a.rs")
        .to_string_lossy()
        .replace('\\', "/");
    assert_eq!(result.output, expected);
}

#[test]
fn no_match_names_the_folder_and_pattern() {
    let (_scratch, root) = bench("none");
    let result = run(&root, json!({ "pattern": "*.zig" }));
    assert!(result.output.starts_with("No files under "));
    assert!(result.output.ends_with(" match *.zig."));
    assert_eq!(result.metadata_json()["count"], json!(0));
}

#[test]
fn the_cap_keeps_the_newest_matches_across_the_whole_walk() {
    let hits: Vec<Hit> = (0..MATCH_CAP as u128 + 50)
        .map(|index| Hit {
            shown: format!("f{index}.rs"),
            modified_ms: index,
        })
        .collect();
    let total = hits.len();
    let mut ranked = newest_first(hits);
    ranked.truncate(MATCH_CAP);
    assert_eq!(ranked[0].shown, format!("f{}.rs", MATCH_CAP + 49));
    assert!(ranked.iter().all(|hit| hit.modified_ms >= 50));
    let output = render(&ranked, total, "*.rs", "/repo");
    assert!(output.ends_with(&format!(
        "[{MATCH_CAP} newest of {total} matches shown: narrow the pattern or path for the rest]"
    )));
}
