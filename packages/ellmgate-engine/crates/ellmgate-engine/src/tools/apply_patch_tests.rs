use super::*;
use serde_json::json;

fn scratch(name: &str) -> (std::path::PathBuf, ToolContext) {
    let dir = std::env::temp_dir().join(format!("ellmgate-engine-apply-patch-{name}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let text = dir.to_string_lossy().to_string();
    let ctx = ToolContext {
        session_id: String::new(),
        message_id: String::new(),
        worktree: text.clone(),
        cwd: text.clone(),
        directory: text,
    };
    (dir, ctx)
}

fn run(ctx: &ToolContext, patch: &str) -> anyhow::Result<ToolResult> {
    execute(&json!({ "patchText": patch }), ctx)
}

#[test]
fn one_patch_adds_updates_moves_and_deletes() {
    let (dir, ctx) = scratch("all-kinds");
    std::fs::write(dir.join("keep.txt"), "one\ntwo\n").unwrap();
    std::fs::write(dir.join("old.txt"), "alpha\n").unwrap();
    std::fs::write(dir.join("gone.txt"), "bye\n").unwrap();
    let patch = "*** Begin Patch\n*** Add File: sub/new.txt\n+fresh\n*** Update File: keep.txt\n@@\n-two\n+TWO\n*** Update File: old.txt\n*** Move to: moved/new_name.txt\n@@\n-alpha\n+beta\n*** Delete File: gone.txt\n*** End Patch";
    let result = run(&ctx, patch).unwrap();

    assert_eq!(
        std::fs::read_to_string(dir.join("sub/new.txt")).unwrap(),
        "fresh\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("keep.txt")).unwrap(),
        "one\nTWO\n"
    );
    assert!(!dir.join("old.txt").exists());
    assert_eq!(
        std::fs::read_to_string(dir.join("moved/new_name.txt")).unwrap(),
        "beta\n"
    );
    assert!(!dir.join("gone.txt").exists());

    assert_eq!(
        result.output,
        "Success. Updated the following files:\nA sub/new.txt\nM keep.txt\nM moved/new_name.txt\nD gone.txt"
    );
    let metadata = result.metadata_json();
    let files = metadata["files"].as_array().unwrap();
    let kinds: Vec<&str> = files
        .iter()
        .map(|f| f["change"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, vec!["add", "update", "move", "delete"]);
    assert_eq!(files[2]["relativePath"], json!("moved/new_name.txt"));
    assert!(
        files[2]["movePath"]
            .as_str()
            .unwrap()
            .ends_with("new_name.txt")
    );
    assert_eq!(files[0]["movePath"], Value::Null);
    assert_eq!(files[1]["diffStats"]["additions"], json!(1));
    assert_eq!(files[1]["diffStats"]["deletions"], json!(1));
    assert_eq!(files[3]["diffStats"]["deletions"], json!(1));
    assert!(
        result.metadata_json()["diff"]
            .as_str()
            .unwrap()
            .contains("+TWO")
    );
}

#[test]
fn a_failing_edit_writes_nothing() {
    let (dir, ctx) = scratch("atomic");
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    let patch = "*** Begin Patch\n*** Add File: created.txt\n+x\n*** Update File: a.txt\n@@\n-missing\n+b\n*** End Patch";
    let error = run(&ctx, patch).unwrap_err().to_string();
    assert!(error.contains("missing"), "{error}");
    assert!(!dir.join("created.txt").exists());
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "a\n");
}

#[test]
fn updating_a_missing_file_is_rejected() {
    let (_dir, ctx) = scratch("missing");
    let patch = "*** Begin Patch\n*** Update File: nope.txt\n@@\n-a\n+b\n*** End Patch";
    let error = run(&ctx, patch).unwrap_err().to_string();
    assert!(error.contains("nope.txt"), "{error}");
}

#[test]
fn deleting_a_missing_file_is_rejected() {
    let (_dir, ctx) = scratch("missing-delete");
    let patch = "*** Begin Patch\n*** Delete File: nope.txt\n*** End Patch";
    assert!(run(&ctx, patch).is_err());
}

#[test]
fn an_empty_patch_is_rejected() {
    let (_dir, ctx) = scratch("empty");
    assert!(run(&ctx, "*** Begin Patch\n*** End Patch").is_err());
    assert!(run(&ctx, "not a patch").is_err());
    assert!(execute(&json!({ "patchText": "" }), &ctx).is_err());
}

#[test]
fn permission_patterns_list_each_path_once() {
    let (_dir, ctx) = scratch("patterns");
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n-x\n+y\n*** End Patch";
    assert_eq!(
        permission_patterns(&ctx, patch),
        Some(vec![String::from("a.txt"), String::from("b.txt")])
    );
    assert_eq!(permission_patterns(&ctx, "garbage"), None);
}
