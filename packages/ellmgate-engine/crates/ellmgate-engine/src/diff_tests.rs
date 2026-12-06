use super::*;

fn hunk_lines(patch: &Value, hunk: usize) -> Vec<String> {
    patch["hunks"][hunk]["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap().to_string())
        .collect()
}

fn numbered(count: usize) -> String {
    (1..=count).map(|n| format!("line{n}\n")).collect()
}

#[test]
fn identical_input_no_hunks() {
    let patch = structured_patch(&PatchRequest {
        context: 3,
        ..PatchRequest::for_file("f", "a\nb\n", "a\nb\n")
    });
    assert_eq!(patch["hunks"].as_array().unwrap().len(), 0);
}

#[test]
fn single_line_change_hunk() {
    let patch = structured_patch(&PatchRequest {
        context: 3,
        ..PatchRequest::for_file("f", "a\nb\nc\n", "a\nB\nc\n")
    });
    let hunks = patch["hunks"].as_array().unwrap();
    assert_eq!(hunks.len(), 1);
    assert_eq!(hunk_lines(&patch, 0), vec![" a", "-b", "+B", " c"]);
    assert_eq!(hunks[0]["oldStart"], json!(1));
}

#[test]
fn create_two_files_patch_format() {
    let out = create_two_files_patch(&PatchRequest {
        new_file: "new",
        context: 3,
        ..PatchRequest::for_file("old", "a\nb\n", "a\nc\n")
    });
    assert!(out.contains("--- old"));
    assert!(out.contains("+++ new"));
    assert!(out.contains("@@ -1,2 +1,2 @@"));
    assert!(out.contains("-b"));
    assert!(out.contains("+c"));
    assert!(out.ends_with('\n'));
}

#[test]
fn the_patch_text_starts_with_the_file_headers() {
    let out = create_two_files_patch(&PatchRequest::for_file("f.txt", "a\n", "b\n"));
    assert_eq!(out, "--- f.txt\n+++ f.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n");
}

#[test]
fn header_labels_follow_a_tab() {
    let out = create_two_files_patch(&PatchRequest {
        old_header: Some("old"),
        new_header: Some("new"),
        ..PatchRequest::for_file("f", "a\n", "b\n")
    });
    assert!(out.starts_with("--- f\told\n+++ f\tnew\n"));
    let patch = structured_patch(&PatchRequest {
        old_header: Some("old"),
        new_header: Some("new"),
        ..PatchRequest::for_file("f", "a\n", "b\n")
    });
    assert_eq!(patch["oldHeader"], json!("old"));
    assert_eq!(patch["newHeader"], json!("new"));
    assert_eq!(patch["oldFileName"], json!("f"));
    assert_eq!(patch["newFileName"], json!("f"));
}

#[test]
fn a_new_file_uses_a_zero_old_range() {
    let out = create_two_files_patch(&PatchRequest::for_file("f", "", "x\ny\n"));
    assert_eq!(out, "--- f\n+++ f\n@@ -0,0 +1,2 @@\n+x\n+y\n");
}

#[test]
fn a_deleted_file_uses_a_zero_new_range() {
    let out = create_two_files_patch(&PatchRequest::for_file("f", "x\ny\n", ""));
    assert_eq!(out, "--- f\n+++ f\n@@ -1,2 +0,0 @@\n-x\n-y\n");
}

#[test]
fn a_pure_insertion_points_at_the_preceding_line() {
    let patch = structured_patch(&PatchRequest {
        context: 0,
        ..PatchRequest::for_file("f", "a\nb\nc\n", "a\nb\nNEW\nc\n")
    });
    let out = format_patch(&patch);
    assert!(out.contains("@@ -2,0 +3,1 @@\n+NEW\n"), "{out}");
    assert_eq!(patch["hunks"][0]["oldStart"], json!(3));
}

#[test]
fn a_missing_final_newline_is_marked_on_both_sides() {
    let patch = structured_patch(&PatchRequest::for_file("f", "a\nb", "a\nc"));
    assert_eq!(
        hunk_lines(&patch, 0),
        vec![
            " a",
            "-b",
            "\\ No newline at end of file",
            "+c",
            "\\ No newline at end of file",
        ]
    );
}

#[test]
fn adding_a_final_newline_shows_the_last_line_changing() {
    let patch = structured_patch(&PatchRequest::for_file("f", "a\nb", "a\nb\n"));
    assert_eq!(
        hunk_lines(&patch, 0),
        vec![" a", "-b", "\\ No newline at end of file", "+b"]
    );
    assert_eq!(patch["hunks"][0]["oldLines"], json!(2));
    assert_eq!(patch["hunks"][0]["newLines"], json!(2));
}

#[test]
fn an_unterminated_shared_last_line_is_marked_once() {
    let patch = structured_patch(&PatchRequest::for_file("f", "a\nb\nz", "a\nB\nz"));
    assert_eq!(
        hunk_lines(&patch, 0),
        vec![" a", "-b", "+B", " z", "\\ No newline at end of file"]
    );
}

#[test]
fn distant_changes_produce_separate_hunks() {
    let old = numbered(20);
    let new = old
        .replace("line2\n", "two\n")
        .replace("line18\n", "eighteen\n");
    let patch = structured_patch(&PatchRequest::for_file("f", &old, &new));
    let hunks = patch["hunks"].as_array().unwrap();
    assert_eq!(hunks.len(), 2);
    assert_eq!(hunks[0]["oldStart"], json!(1));
    assert_eq!(hunks[0]["oldLines"], json!(5));
    assert_eq!(hunks[1]["oldStart"], json!(15));
    assert_eq!(hunks[1]["oldLines"], json!(6));
    assert_eq!(hunks[1]["newStart"], json!(15));
}

#[test]
fn changes_with_a_short_gap_share_one_hunk() {
    let old = numbered(20);
    let new = old
        .replace("line5\n", "five\n")
        .replace("line11\n", "eleven\n");
    let patch = structured_patch(&PatchRequest::for_file("f", &old, &new));
    let hunks = patch["hunks"].as_array().unwrap();
    assert_eq!(hunks.len(), 1);
    assert_eq!(hunks[0]["oldStart"], json!(2));
    assert_eq!(hunks[0]["oldLines"], json!(13));
}

#[test]
fn a_huge_context_yields_one_hunk_covering_the_file() {
    let old = numbered(10);
    let new = old.replace("line5\n", "five\n");
    let patch = structured_patch(&PatchRequest {
        context: 1 << 30,
        ..PatchRequest::for_file("f", &old, &new)
    });
    let hunks = patch["hunks"].as_array().unwrap();
    assert_eq!(hunks.len(), 1);
    assert_eq!(hunks[0]["oldLines"], json!(10));
    assert_eq!(hunks[0]["newLines"], json!(10));
}

#[test]
fn ignore_whitespace_hides_indentation_only_changes() {
    let request = PatchRequest {
        ignore_whitespace: true,
        ..PatchRequest::for_file("f", "a\n  b\nc\n", "a\nb   \nC\n")
    };
    let patch = structured_patch(&request);
    assert_eq!(hunk_lines(&patch, 0), vec![" a", " b   ", "-c", "+C"]);
}

#[test]
fn crlf_lines_keep_their_carriage_return() {
    let patch = structured_patch(&PatchRequest::for_file("f", "a\r\nb\r\n", "a\r\nc\r\n"));
    assert_eq!(hunk_lines(&patch, 0), vec![" a\r", "-b\r", "+c\r"]);
}

#[test]
fn format_patch_round_trips_structured_output() {
    let request = PatchRequest::for_file("f", "a\nb\nc\n", "a\nc\nd\n");
    assert_eq!(
        format_patch(&structured_patch(&request)),
        create_two_files_patch(&request)
    );
}

#[test]
fn count_changes_counts_added_and_removed_lines() {
    let (additions, deletions) = count_changes("a\nb\nc\n", "a\nB\nc\nd\n");
    assert_eq!(additions, 2);
    assert_eq!(deletions, 1);
}

#[test]
fn count_changes_on_empty_inputs() {
    assert_eq!(count_changes("", ""), (0, 0));
    assert_eq!(count_changes("", "a\nb\n"), (2, 0));
    assert_eq!(count_changes("a\nb", ""), (0, 2));
}

#[test]
fn trim_diff_removes_common_leading_indentation() {
    let diff = "@@ -1,2 +1,2 @@\n     ctx\n-    old\n+    new\n";
    let trimmed = trim_diff(diff);
    assert_eq!(trimmed, "@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n");
}

#[test]
fn trim_diff_leaves_zero_indent_diffs_untouched() {
    let diff = "@@ -1,1 +1,1 @@\n-old\n+new\n";
    assert_eq!(trim_diff(diff), diff);
}

#[test]
fn trim_diff_ignores_header_lines_when_computing_minimum() {
    let diff = "--- a/file\n+++ b/file\n@@ -1,1 +1,1 @@\n-    old\n+    new\n";
    let trimmed = trim_diff(diff);
    assert_eq!(
        trimmed,
        "--- a/file\n+++ b/file\n@@ -1,1 +1,1 @@\n-old\n+new\n"
    );
}
