use serde_json::Value;

use ellmgate_engine_api::tool_metadata::{DiffStats, WriteMetadata};

use super::{ToolContext, ToolResult, relative_to, resolve_path};
use crate::diff::{PatchRequest, count_changes, create_two_files_patch, trim_diff};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/write.txt");

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let file_path = args
        .get("filePath")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("filePath is required"))?;
    let content = args.get("content").and_then(Value::as_str).unwrap_or("");
    let path = resolve_path(&ctx.cwd, file_path);
    let exists = path.exists();
    let content_old = if exists {
        super::path_guard::read_to_string(&path).unwrap_or_default()
    } else {
        String::new()
    };

    super::path_guard::create_parent_dirs(&path)?;
    super::path_guard::write_file(&path, content.as_bytes())?;

    let title = relative_to(&ctx.worktree, &path);
    let filepath = path.to_string_lossy().replace('\\', "/");
    let diff = trim_diff(&create_two_files_patch(&PatchRequest::for_file(
        &filepath,
        &content_old,
        content,
    )));
    let (additions, deletions) = count_changes(&content_old, content);
    Ok(ToolResult {
        title,
        output: String::from("Wrote file successfully."),
        metadata: Some(super::ToolMetadata::Write(WriteMetadata {
            file_path: filepath,
            existed: exists,
            diff,
            diff_stats: DiffStats {
                additions: additions as u64,
                deletions: deletions as u64,
            },
        })),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn writes_new_file_and_reports_existence() {
        let mut dir = std::env::temp_dir();
        dir.push("ellmgate-engine-write-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("nested/out.txt");
        let ctx = ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.to_string_lossy().to_string(),
            cwd: dir.to_string_lossy().to_string(),
            directory: dir.to_string_lossy().to_string(),
        };
        let args = json!({ "filePath": target.to_string_lossy(), "content": "hello" });
        let result = execute(&args, &ctx).unwrap();
        assert_eq!(result.output, "Wrote file successfully.");
        assert_eq!(result.metadata_json().get("existed"), Some(&json!(false)));
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "hello");

        let again = execute(&args, &ctx).unwrap();
        assert_eq!(again.metadata_json().get("existed"), Some(&json!(true)));
    }

    #[test]
    fn writing_a_brand_new_file_reports_a_diff_that_is_all_additions() {
        let mut dir = std::env::temp_dir();
        dir.push("ellmgate-engine-write-diff-new-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("out.txt");
        let ctx = ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.to_string_lossy().to_string(),
            cwd: dir.to_string_lossy().to_string(),
            directory: dir.to_string_lossy().to_string(),
        };
        let args = json!({ "filePath": target.to_string_lossy(), "content": "one\ntwo\n" });
        let result = execute(&args, &ctx).unwrap();

        let metadata = result.metadata_json();

        let diff = metadata
            .get("diff")
            .and_then(Value::as_str)
            .expect("diff must be present");
        assert!(diff.contains("+one"));
        assert!(diff.contains("+two"));
        let metadata = result.metadata_json();
        let filediff = metadata
            .get("diffStats")
            .expect("diffStats must be present");
        assert_eq!(filediff.get("additions").and_then(Value::as_u64), Some(2));
        assert_eq!(filediff.get("deletions").and_then(Value::as_u64), Some(0));
    }

    #[test]
    fn overwriting_an_existing_file_reports_a_diff_against_the_old_content() {
        let mut dir = std::env::temp_dir();
        dir.push("ellmgate-engine-write-diff-overwrite-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("out.txt");
        std::fs::write(&target, "old line\n").unwrap();
        let ctx = ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.to_string_lossy().to_string(),
            cwd: dir.to_string_lossy().to_string(),
            directory: dir.to_string_lossy().to_string(),
        };
        let args = json!({ "filePath": target.to_string_lossy(), "content": "new line\n" });
        let result = execute(&args, &ctx).unwrap();

        let metadata = result.metadata_json();

        let diff = metadata
            .get("diff")
            .and_then(Value::as_str)
            .expect("diff must be present");
        assert!(diff.contains("-old line"));
        assert!(diff.contains("+new line"));
        let metadata = result.metadata_json();
        let filediff = metadata
            .get("diffStats")
            .expect("diffStats must be present");
        assert_eq!(filediff.get("additions").and_then(Value::as_u64), Some(1));
        assert_eq!(filediff.get("deletions").and_then(Value::as_u64), Some(1));
    }
}
