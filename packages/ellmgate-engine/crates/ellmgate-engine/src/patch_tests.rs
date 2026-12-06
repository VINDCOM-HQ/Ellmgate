use super::*;

fn only_edits(patch: &str) -> Vec<LineEdit> {
    match parse_document(patch).unwrap().into_iter().next() {
        Some(FileOp::Modify { edits, .. }) => edits,
        _ => panic!("expected a modify operation"),
    }
}

fn apply(original: &str, patch: &str) -> Result<String, String> {
    rewrite_text(original, "a.txt", &only_edits(patch))
}

#[test]
fn an_add_section_becomes_newline_terminated_text() {
    let ops =
        parse_document("*** Begin Patch\n*** Add File: new.txt\n+hello\n+world\n*** End Patch")
            .unwrap();
    assert_eq!(
        ops,
        vec![FileOp::Create {
            path: String::from("new.txt"),
            text: String::from("hello\nworld\n"),
        }]
    );
}

#[test]
fn an_empty_add_section_creates_an_empty_file() {
    let ops = parse_document("*** Begin Patch\n*** Add File: empty.txt\n*** End Patch").unwrap();
    assert_eq!(
        ops,
        vec![FileOp::Create {
            path: String::from("empty.txt"),
            text: String::new(),
        }]
    );
}

#[test]
fn every_operation_kind_parses_in_order() {
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+a\n*** Delete File: b.txt\n*** Update File: c.txt\n*** Move to: d/c.txt\n@@ fn main\n-old\n+new\n*** End Patch";
    let ops = parse_document(patch).unwrap();
    assert_eq!(ops.len(), 3);
    assert_eq!(ops[0].touched_paths(), vec!["a.txt"]);
    assert_eq!(
        ops[1],
        FileOp::Remove {
            path: String::from("b.txt")
        }
    );
    match &ops[2] {
        FileOp::Modify {
            path,
            rename_to,
            edits,
        } => {
            assert_eq!(path, "c.txt");
            assert_eq!(rename_to.as_deref(), Some("d/c.txt"));
            assert_eq!(edits.len(), 1);
            assert_eq!(edits[0].anchor.as_deref(), Some("fn main"));
            assert_eq!(edits[0].before, vec![String::from("old")]);
            assert_eq!(edits[0].after, vec![String::from("new")]);
        }
        _ => panic!("expected modify"),
    }
    assert_eq!(ops[2].touched_paths(), vec!["c.txt", "d/c.txt"]);
}

#[test]
fn missing_markers_are_rejected() {
    assert!(parse_document("no markers here").is_err());
    assert!(parse_document("*** End Patch\n*** Begin Patch").is_err());
    assert!(parse_document("*** Begin Patch\n*** Add File: a\n+x").is_err());
}

#[test]
fn an_empty_patch_has_no_operations() {
    assert_eq!(
        parse_document("*** Begin Patch\n*** End Patch").unwrap(),
        vec![]
    );
}

#[test]
fn a_heredoc_wrapper_is_removed() {
    let patch = "cat <<'EOF'\n*** Begin Patch\n*** Delete File: x.txt\n*** End Patch\nEOF";
    assert_eq!(
        parse_document(patch).unwrap(),
        vec![FileOp::Remove {
            path: String::from("x.txt")
        }]
    );
    let bare = "<<EOF\n*** Begin Patch\n*** Delete File: y.txt\n*** End Patch\nEOF";
    assert_eq!(parse_document(bare).unwrap().len(), 1);
}

#[test]
fn crlf_patch_text_parses_like_lf() {
    let patch = "*** Begin Patch\r\n*** Add File: w.txt\r\n+one\r\n*** End Patch\r\n";
    assert_eq!(
        parse_document(patch).unwrap(),
        vec![FileOp::Create {
            path: String::from("w.txt"),
            text: String::from("one\n"),
        }]
    );
}

#[test]
fn update_derives_new_content() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n line one\n-line two\n+line TWO\n line three\n*** End Patch";
    let result = apply("line one\nline two\nline three\n", patch).unwrap();
    assert_eq!(result, "line one\nline TWO\nline three\n");
}

#[test]
fn change_lines_before_any_anchor_form_an_edit() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n-b\n+B\n*** End Patch";
    assert_eq!(apply("a\nb\nc\n", patch).unwrap(), "a\nB\nc\n");
}

#[test]
fn the_anchor_selects_the_later_occurrence() {
    let original = "fn one() {\n    x\n}\nfn two() {\n    x\n}\n";
    let patch =
        "*** Begin Patch\n*** Update File: a.txt\n@@ fn two() {\n-    x\n+    y\n*** End Patch";
    assert_eq!(
        apply(original, patch).unwrap(),
        "fn one() {\n    x\n}\nfn two() {\n    y\n}\n"
    );
}

#[test]
fn several_edits_apply_top_to_bottom() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+A\n@@\n-c\n+C\n*** End Patch";
    assert_eq!(apply("a\nb\nc\nd\n", patch).unwrap(), "A\nb\nC\nd\n");
}

#[test]
fn a_missing_anchor_reports_the_anchor() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@ fn nowhere\n-a\n+b\n*** End Patch";
    let error = apply("a\n", patch).unwrap_err();
    assert!(error.contains("fn nowhere"), "{error}");
    assert!(error.starts_with("a.txt:"), "{error}");
}

#[test]
fn missing_lines_are_reported_with_their_text() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-zzz\n+b\n*** End Patch";
    let error = apply("a\n", patch).unwrap_err();
    assert!(error.contains("zzz"), "{error}");
}

#[test]
fn indentation_and_spacing_drift_is_tolerated() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-let  x =   1;\n+    let x = 2;\n*** End Patch";
    assert_eq!(
        apply("fn f() {\n    let x = 1;\n}\n", patch).unwrap(),
        "fn f() {\n    let x = 2;\n}\n"
    );
}

#[test]
fn typographic_quotes_and_dashes_are_tolerated() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-say(\u{201C}hi\u{201D}) \u{2014} ok\n+say(\"bye\") - ok\n*** End Patch";
    assert_eq!(
        apply("say(\"hi\") - ok\n", patch).unwrap(),
        "say(\"bye\") - ok\n"
    );
}

#[test]
fn an_exact_match_beats_an_earlier_loose_match() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-x = 1\n+x = 2\n*** End Patch";
    assert_eq!(
        apply("  x  =  1\nx = 1\n", patch).unwrap(),
        "  x  =  1\nx = 2\n"
    );
}

#[test]
fn the_end_of_file_marker_prefers_the_last_occurrence() {
    let patch =
        "*** Begin Patch\n*** Update File: a.txt\n@@\n-end\n+END\n*** End of File\n*** End Patch";
    assert_eq!(apply("end\nmid\nend\n", patch).unwrap(), "end\nmid\nEND\n");
}

#[test]
fn an_insertion_without_anchor_appends_to_the_file() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n+tail\n*** End Patch";
    assert_eq!(apply("a\nb\n", patch).unwrap(), "a\nb\ntail\n");
}

#[test]
fn an_insertion_after_an_anchor_lands_below_it() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@ [deps]\n+serde = \"1\"\n*** End Patch";
    assert_eq!(
        apply("[package]\n[deps]\ntokio = \"1\"\n", patch).unwrap(),
        "[package]\n[deps]\nserde = \"1\"\ntokio = \"1\"\n"
    );
}

#[test]
fn a_trailing_blank_context_line_is_optional() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n \n*** End Patch";
    assert_eq!(apply("x\na\n", patch).unwrap(), "x\nb\n");
}

#[test]
fn bare_blank_lines_inside_an_edit_count_as_context() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n a\n\n-b\n+B\n\n*** End Patch";
    assert_eq!(apply("a\n\nb\nc\n", patch).unwrap(), "a\n\nB\nc\n");
}

#[test]
fn crlf_files_keep_crlf_line_breaks() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-two\n+TWO\n*** End Patch";
    assert_eq!(apply("one\r\ntwo\r\n", patch).unwrap(), "one\r\nTWO\r\n");
}

#[test]
fn a_trailing_blank_line_in_the_file_survives() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** End Patch";
    assert_eq!(apply("a\n\n", patch).unwrap(), "b\n\n");
}

#[test]
fn deleting_every_line_leaves_an_empty_file() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n-b\n*** End Patch";
    assert_eq!(apply("a\nb\n", patch).unwrap(), "");
}

#[test]
fn a_file_without_a_final_newline_gains_one() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** End Patch";
    assert_eq!(apply("a", patch).unwrap(), "b\n");
}
