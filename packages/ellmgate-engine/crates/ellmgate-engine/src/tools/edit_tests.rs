use super::*;
use serde_json::json;

#[test]
fn simple_exact_replace() {
    assert_eq!(
        replace("let x = 1;\nlet y = 2;", "let x = 1;", "let x = 42;", false).unwrap(),
        "let x = 42;\nlet y = 2;"
    );
}

#[test]
fn replace_all_occurrences() {
    assert_eq!(replace("a a a", "a", "b", true).unwrap(), "b b b");
}

#[test]
fn multiple_matches_without_replace_all_errors() {
    let err = replace("a\na", "a", "b", false).unwrap_err().to_string();
    assert!(err.contains("multiple matches"));
}

#[test]
fn not_found_errors() {
    let err = replace("hello", "xyz", "abc", false)
        .unwrap_err()
        .to_string();
    assert!(err.contains("not found"));
}

#[test]
fn an_indented_line_matches_its_unindented_text() {
    let content = "fn main() {\n    let x = 1;\n}";
    let out = replace(content, "let x = 1;", "let x = 2;", false).unwrap();
    assert_eq!(out, "fn main() {\n    let x = 2;\n}");
}

fn test_ctx(dir: &std::path::Path) -> ToolContext {
    ToolContext {
        session_id: String::new(),
        message_id: String::new(),
        worktree: dir.to_string_lossy().to_string(),
        cwd: dir.to_string_lossy().to_string(),
        directory: dir.to_string_lossy().to_string(),
    }
}

#[test]
fn execute_attaches_a_real_diff_and_filediff_for_an_existing_file() {
    let mut dir = std::env::temp_dir();
    dir.push("ellmgate-engine-edit-diff-test");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let target = dir.join("main.rs");
    std::fs::write(&target, "fn main() {\n    let x = 1;\n}\n").unwrap();

    let args = json!({
        "filePath": target.to_string_lossy(),
        "oldString": "let x = 1;",
        "newString": "let x = 2;",
    });
    let result = execute(&args, &test_ctx(&dir)).unwrap();

    let metadata = result.metadata_json();

    let diff = metadata
        .get("diff")
        .and_then(Value::as_str)
        .expect("diff must be present");
    assert!(
        diff.contains("-    let x = 1;"),
        "diff missing the removed line: {diff}"
    );
    assert!(
        diff.contains("+    let x = 2;"),
        "diff missing the added line: {diff}"
    );

    let filediff = metadata
        .get("diffStats")
        .expect("diffStats must be present");
    assert_eq!(filediff.get("additions").and_then(Value::as_u64), Some(1));
    assert_eq!(filediff.get("deletions").and_then(Value::as_u64), Some(1));
}

#[test]
fn execute_attaches_diff_against_empty_content_when_creating_a_new_file() {
    let mut dir = std::env::temp_dir();
    dir.push("ellmgate-engine-edit-diff-new-file-test");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let target = dir.join("fresh.txt");

    let args = json!({
        "filePath": target.to_string_lossy(),
        "oldString": "",
        "newString": "hello\nworld\n",
    });
    let result = execute(&args, &test_ctx(&dir)).unwrap();

    let metadata = result.metadata_json();

    let diff = metadata
        .get("diff")
        .and_then(Value::as_str)
        .expect("diff must be present");
    assert!(diff.contains("+hello"));
    assert!(diff.contains("+world"));

    let filediff = metadata
        .get("diffStats")
        .expect("diffStats must be present");
    assert_eq!(filediff.get("additions").and_then(Value::as_u64), Some(2));
    assert_eq!(filediff.get("deletions").and_then(Value::as_u64), Some(0));
}

#[test]
fn replace_all_counts_every_exact_occurrence() {
    assert_eq!(replace("x1 x2 x3", "x", "y", true).unwrap(), "y1 y2 y3");
}

#[test]
fn identical_strings_are_rejected() {
    assert!(replace("abc", "b", "b", false).is_err());
}

#[test]
fn an_empty_old_string_does_not_match_existing_content() {
    let err = replace("abc", "", "x", false).unwrap_err().to_string();
    assert!(err.contains("not found"));
}

#[test]
fn trailing_whitespace_in_the_file_is_tolerated() {
    let content = "a = 1;   
b = 2;
";
    assert_eq!(
        replace(
            content,
            "a = 1;
b = 2;",
            "a = 3;
b = 4;",
            false
        )
        .unwrap(),
        "a = 3;
b = 4;
"
    );
}

#[test]
fn crlf_lines_match_an_lf_old_string() {
    let content = "one
two
three
";
    assert_eq!(
        replace(
            content, "one
two", "ONE
TWO", false
        )
        .unwrap(),
        "ONE
TWO
three
"
    );
}

#[test]
fn an_unindented_block_is_reindented_to_the_file() {
    let content = "impl A {
    fn f() {
        call();
    }
}
";
    let old = "fn f() {
    call();
}";
    let new = "fn f() {
    call();
    again();
}";
    assert_eq!(
        replace(content, old, new, false).unwrap(),
        "impl A {
    fn f() {
        call();
        again();
    }
}
"
    );
}

#[test]
fn an_over_indented_block_is_dedented_to_the_file() {
    let content = "fn f() {
  go();
}
";
    let old = "        fn f() {
          go();
        }";
    let new = "        fn f() {
          stop();
        }";
    assert_eq!(
        replace(content, old, new, false).unwrap(),
        "fn f() {
  stop();
}
"
    );
}

#[test]
fn a_replacement_already_at_file_indentation_is_left_alone() {
    let content = "{
    a();
    b();
}
";
    let old = "a();
b();";
    let new = "    c();";
    assert_eq!(
        replace(content, old, new, false).unwrap(),
        "{
    c();
}
"
    );
}

#[test]
fn a_trailing_newline_in_old_string_consumes_the_line_break() {
    let content = "  keep
  drop
  tail
";
    assert_eq!(
        replace(
            content,
            "keep
drop
",
            "kept
",
            false
        )
        .unwrap(),
        "  kept
  tail
"
    );
}

#[test]
fn inner_spacing_drift_matches_within_a_line() {
    let content = "let total = price  *  count;
";
    assert_eq!(
        replace(content, "price * count", "price * qty", false).unwrap(),
        "let total = price * qty;
"
    );
}

#[test]
fn spacing_drift_across_lines_matches() {
    let content = "call(a,
     b);
";
    assert_eq!(
        replace(content, "call(a, b);", "call(a, c);", false).unwrap(),
        "call(a, c);
"
    );
}

#[test]
fn over_escaped_old_string_is_decoded() {
    let content = "say(\"hi\")
next
";
    assert_eq!(
        replace(content, "say(\\\"hi\\\")\nnext", "done", false).unwrap(),
        "done
"
    );
}

#[test]
fn ambiguous_tolerant_matches_are_reported() {
    let content = "  x = 1
  y
  x = 1
";
    let err = replace(content, "x  =  1", "x = 2", false)
        .unwrap_err()
        .to_string();
    assert!(err.contains("multiple matches"), "{err}");
}

#[test]
fn replace_all_changes_every_tolerant_match() {
    let content = "	x = 1
  y
    x = 1
";
    assert_eq!(
        replace(content, "x  =  1", "x = 2", true).unwrap(),
        "	x = 2
  y
    x = 2
"
    );
}

#[test]
fn an_exact_match_wins_over_a_tolerant_one() {
    let content = "a  b
a b
";
    assert_eq!(
        replace(content, "a b", "c", false).unwrap(),
        "a  b
c
"
    );
}

#[test]
fn overlapping_line_windows_are_ambiguous() {
    let content = " x
 x
 x
";
    let err = replace(
        content, "x
x", "y", false,
    )
    .unwrap_err()
    .to_string();
    assert!(err.contains("multiple matches"), "{err}");
    assert_eq!(
        replace(
            content, "x
x", "y", true
        )
        .unwrap(),
        " y
 x
"
    );
}

#[test]
fn blank_only_old_strings_never_match_by_tolerance() {
    let err = replace(
        "a

b
", "   
", "x", false,
    )
    .unwrap_err()
    .to_string();
    assert!(err.contains("not found"), "{err}");
}
