use serde_json::json;
use std::path::{Path, PathBuf};

use ellmgate_safe_remove::ScratchDir;

use super::*;

fn bench(label: &str, files: &[&str]) -> (ScratchDir, PathBuf) {
    let scratch =
        ScratchDir::new(&format!("ellmgate-ls-{label}")).unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(&scratch.path().join("work")).to_path_buf();
    std::fs::create_dir_all(&root).unwrap_or_else(|error| panic!("{error}"));
    for file in files {
        let path = root.join(file);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap_or_else(|error| panic!("{error}"));
        }
        std::fs::write(path, "x").unwrap_or_else(|error| panic!("{error}"));
    }
    (scratch, root)
}

fn context(root: &Path) -> ToolContext {
    let root = root.to_string_lossy().into_owned();
    ToolContext {
        session_id: String::from("ses_test"),
        message_id: String::from("msg_test"),
        worktree: root.clone(),
        cwd: root.clone(),
        directory: root,
    }
}

fn list(root: &Path, args: Value) -> ToolResult {
    execute(&args, &context(root)).unwrap_or_else(|error| panic!("{error}"))
}

#[test]
fn files_are_grouped_under_their_folder_path_with_root_files_first() {
    let (_scratch, root) = bench(
        "groups",
        &[
            "README.md",
            "src/lib.rs",
            "src/main.rs",
            "src/tools/read.rs",
        ],
    );
    let result = list(&root, json!({}));
    let heading = format!("{}/ (4 files)\n", root.to_string_lossy().replace('\\', "/"));
    assert_eq!(
        result.output,
        format!("{heading}./\n  README.md\nsrc/\n  lib.rs\n  main.rs\nsrc/tools/\n  read.rs\n")
    );
    assert_eq!(result.metadata_json()["count"], json!(4));
    assert_eq!(result.metadata_json()["truncated"], json!(false));
}

#[test]
fn dependency_build_and_vcs_folders_are_hidden_at_any_depth() {
    let (_scratch, root) = bench(
        "hidden",
        &[
            "app.ts",
            "node_modules/pkg/index.js",
            "web/node_modules/pkg/index.js",
            "target/debug/app",
            ".venv/lib/site.py",
            "src/build/output.js",
        ],
    );
    let result = list(&root, json!({}));
    assert_eq!(
        result.metadata_json()["count"],
        json!(1),
        "{}",
        result.output
    );
    assert!(result.output.contains("  app.ts"));
}

#[test]
fn caller_ignore_patterns_are_applied_on_top() {
    let (_scratch, root) = bench("extra", &["keep.rs", "drop.log", "logs/a.txt"]);
    let result = list(&root, json!({ "ignore": ["*.log", "logs/"] }));
    assert_eq!(
        result.metadata_json()["count"],
        json!(1),
        "{}",
        result.output
    );
}

#[test]
fn a_large_tree_keeps_the_shallowest_files_and_says_so() {
    let mut deep: Vec<String> = (0..LISTING_CAP)
        .map(|index| format!("deep/nested/file{index}.txt"))
        .collect();
    deep.push(String::from("top.txt"));
    let (files, total) = shallowest_first(deep);
    assert_eq!(total, LISTING_CAP + 1);
    assert_eq!(files.len(), LISTING_CAP);
    assert_eq!(files[0], "top.txt");
    let output = render("/repo", &files, total);
    assert!(output.ends_with(&format!(
        "[showing the {LISTING_CAP} shallowest of {total} files: pass a deeper path or more ignore patterns]\n"
    )));
}

#[test]
fn windows_separators_are_normalised_before_grouping() {
    let (files, _) = shallowest_first(vec![String::from("src\\lib.rs")]);
    assert_eq!(
        render("C:/repo", &files, 1),
        "C:/repo/ (1 file)\nsrc/\n  lib.rs\n"
    );
}
