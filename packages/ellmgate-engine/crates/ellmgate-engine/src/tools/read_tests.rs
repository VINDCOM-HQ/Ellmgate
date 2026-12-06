use ellmgate_safe_remove::ScratchDir;
use serde_json::json;

use super::view::{DEFAULT_WINDOW_LINES, LINE_CHAR_CAP, OUTPUT_BUDGET_BYTES};
use super::*;

fn window(start: usize, max_lines: Option<usize>) -> ReadWindow<'static> {
    ReadWindow {
        label: "src/app.rs",
        start,
        max_lines,
    }
}

fn numbered(count: usize) -> String {
    (1..=count)
        .map(|n| format!("line{n}"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn a_whole_file_gets_a_header_aligned_numbers_and_an_end_marker() {
    let rendered = render_window("alpha\nbeta\ngamma\n", &window(0, None));
    assert_eq!(
        rendered.output,
        "src/app.rs: lines 1-3 of 3\n1: alpha\n2: beta\n3: gamma\n[end of file]"
    );
    assert_eq!(rendered.preview, "alpha\nbeta\ngamma");
    assert!(!rendered.truncated);
}

#[test]
fn numbers_are_padded_to_the_widest_line_shown() {
    let rendered = render_window(&numbered(12), &window(7, Some(4)));
    assert!(rendered.output.starts_with(
        "src/app.rs: lines 8-11 of 12\n 8: line8\n 9: line9\n10: line10\n11: line11\n"
    ));
    assert!(
        rendered
            .output
            .ends_with("[1 more line: read again with offset 11]")
    );
    assert!(rendered.truncated);
    assert_eq!((rendered.first_line, rendered.last_line), (8, 11));
}

#[test]
fn the_default_window_covers_a_file_at_the_house_size_ceiling() {
    let rendered = render_window(&numbered(DEFAULT_WINDOW_LINES), &window(0, None));
    assert!(!rendered.truncated);
    let longer = render_window(&numbered(DEFAULT_WINDOW_LINES + 5), &window(0, None));
    assert!(longer.output.ends_with(&format!(
        "[5 more lines: read again with offset {DEFAULT_WINDOW_LINES}]"
    )));
}

#[test]
fn long_lines_are_clipped_with_the_count_of_hidden_characters() {
    let line = "x".repeat(LINE_CHAR_CAP + 40);
    let rendered = render_window(&line, &window(0, None));
    assert!(
        rendered
            .output
            .contains(&format!("{}… (+40 chars)", "x".repeat(LINE_CHAR_CAP)))
    );
}

#[test]
fn the_output_budget_stops_early_and_says_where_to_resume() {
    let wide = (0..400)
        .map(|_| "y".repeat(LINE_CHAR_CAP))
        .collect::<Vec<_>>()
        .join("\n");
    let rendered = render_window(&wide, &window(0, None));
    assert!(rendered.truncated);
    assert!(rendered.output.len() < OUTPUT_BUDGET_BYTES + 4096);
    assert!(rendered.output.ends_with(&format!(
        "[output budget of 32 KiB reached: read again with offset {}]",
        rendered.last_line
    )));
}

#[test]
fn empty_files_and_offsets_past_the_end_are_described_not_failed() {
    assert_eq!(
        render_window("", &window(0, None)).output,
        "src/app.rs: empty file"
    );
    assert_eq!(
        render_window("a\nb", &window(9, None)).output,
        "src/app.rs: offset 9 is past the last line (2)"
    );
}

#[test]
fn carriage_returns_are_not_echoed() {
    let rendered = render_window("one\r\ntwo\r\n", &window(0, None));
    assert!(rendered.output.contains("1: one\n2: two\n"));
}

#[test]
fn binary_detection_uses_content_not_extensions() {
    assert!(looks_binary(b"ab\0cd"));
    assert!(looks_binary(&[1u8, 2, 3, 4, 5, b'a']));
    assert!(!looks_binary(b"plain text\twith tab\r\n"));
    assert!(!looks_binary(b"\x1b[31mcoloured log\x1b[0m"));
    assert!(!looks_binary(b""));
}

fn context(root: &std::path::Path) -> ToolContext {
    let root = root.to_string_lossy().into_owned();
    ToolContext {
        session_id: String::from("ses_test"),
        message_id: String::from("msg_test"),
        worktree: root.clone(),
        cwd: root.clone(),
        directory: root,
    }
}

#[test]
fn missing_files_suggest_names_that_share_the_stem() {
    let scratch =
        ScratchDir::new("ellmgate-read-missing").unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    for name in ["config.yaml", "config.local.json", "notes.txt"] {
        std::fs::write(root.join(name), "x").unwrap_or_else(|error| panic!("{error}"));
    }
    let error = execute(&json!({ "filePath": "config.yml" }), &context(&root))
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(error.starts_with("No file at "), "{error}");
    assert!(error.contains("config.yaml"), "{error}");
    assert!(!error.contains("notes.txt"), "{error}");
}

#[test]
fn folders_are_pointed_at_the_list_tool() {
    let scratch = ScratchDir::new("ellmgate-read-folder").unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    std::fs::create_dir_all(root.join("src")).unwrap_or_else(|error| panic!("{error}"));
    let error = execute(&json!({ "filePath": "src" }), &context(&root))
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(error.contains("Use the list tool"), "{error}");
}

#[test]
fn execute_reports_the_line_window_in_metadata() {
    let scratch = ScratchDir::new("ellmgate-read-meta").unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    std::fs::write(root.join("a.txt"), numbered(30)).unwrap_or_else(|error| panic!("{error}"));
    let result = execute(
        &json!({ "filePath": "a.txt", "offset": 10, "limit": 5 }),
        &context(&root),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        result.metadata_json()["lines"],
        json!({ "first": 11, "last": 15, "total": 30 })
    );
    assert_eq!(result.metadata_json()["truncated"], json!(true));
    assert!(result.output.starts_with("a.txt: lines 11-15 of 30\n"));
}
