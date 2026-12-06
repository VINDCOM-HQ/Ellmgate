use super::diff::{diff_lines, parse_hunk_header};
use super::markdown::{highlight_code, parse_inline, wrap_segments};
use super::*;
use crate::theme::Theme;

#[test]
fn wraps_on_word_boundaries() {
    let out = wrap_words("the quick brown fox jumps", 9);
    assert!(out.iter().all(|l| UnicodeWidthStr::width(l.as_str()) <= 9));
    assert_eq!(out.first().map(String::as_str), Some("the quick"));
}

#[test]
fn hard_breaks_a_word_longer_than_the_width() {
    let out = wrap_words("supercalifragilistic", 5);
    assert!(out.len() >= 4);
    assert!(out.iter().all(|l| UnicodeWidthStr::width(l.as_str()) <= 5));
    assert!(out.last().is_some_and(|l| !l.is_empty()));
}

#[test]
fn wrap_words_leaves_no_trailing_empty_after_hard_break() {
    let out = wrap_words("prefix supercalifragilisticexpialidocious", 8);
    assert!(out.iter().all(|l| !l.is_empty()));
}

#[test]
fn leading_space_does_not_produce_an_empty_first_row() {
    let out = wrap_words("   indented start of a longer wrapped line here", 12);
    assert!(out.first().is_some_and(|l| !l.trim().is_empty()) || out.len() == 1);
}

#[test]
fn diff_lines_number_context_additions_and_deletions() {
    let theme = Theme::dusk();
    let diff = "--- a\n+++ b\n@@ -10,3 +10,3 @@\n ctx\n-gone\n+added\n more";
    let lines = diff_lines(diff, &theme, 24, 80, false);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("@@ -10,3 +10,3 @@")));
    assert!(text.iter().any(|l| l.contains("  10   10  ctx")));
    assert!(
        text.iter()
            .any(|l| l.trim_start().starts_with("11") && l.contains("-gone"))
    );
    assert!(text.iter().any(|l| l.contains("  11 +added")));
    assert!(
        !text
            .iter()
            .any(|l| l.contains("--- a") || l.contains("+++ b"))
    );
}

#[test]
fn parse_hunk_header_extracts_start_lines() {
    assert_eq!(
        parse_hunk_header("@@ -12,7 +14,8 @@ fn foo()"),
        Some((12, 14))
    );
    assert_eq!(parse_hunk_header("@@ -0,0 +1,210 @@"), Some((0, 1)));
}

#[test]
fn wide_diff_renders_side_by_side_with_both_columns() {
    let theme = Theme::dusk();
    let diff = "@@ -1,2 +1,2 @@\n ctx\n-removed line\n+added line";
    let lines = render_diff(diff, &theme, 24, 160, false);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains(" │ ")));
    let paired = text
        .iter()
        .find(|l| l.contains("removed line") && l.contains("added line"));
    assert!(paired.is_some(), "removed and added should share one row");
}

#[test]
fn conceal_drops_the_code_gutter_bar() {
    let theme = Theme::dusk();
    let md = "```\nfn main() {}\n```";
    let normal = markdown_lines(md, &theme, 60, false);
    let concealed = markdown_lines(md, &theme, 60, true);
    assert!(normal.iter().any(|line| line.to_string().contains('│')));
    assert!(!concealed.iter().any(|line| line.to_string().contains('│')));
}

#[test]
fn diff_wrap_wraps_a_long_line_into_multiple_rows() {
    let theme = Theme::dusk();
    let long = "word ".repeat(40);
    let diff = format!("@@ -1,1 +1,1 @@\n+{}", long.trim());
    let wrapped = render_diff(&diff, &theme, 24, 50, true);
    let unwrapped = render_diff(&diff, &theme, 24, 50, false);
    assert!(wrapped.len() > unwrapped.len());
    assert!(wrapped.len() > 2);
}

#[test]
fn diff_wrap_forces_unified_rendering_even_when_wide() {
    let theme = Theme::dusk();
    let diff = "@@ -1,1 +1,1 @@\n-removed line\n+added line";
    let wrapped = render_diff(diff, &theme, 24, 160, true);
    let text: Vec<String> = wrapped
        .iter()
        .map(|line| line.to_string())
        .skip_while(|line| line.is_empty())
        .collect();
    assert!(
        text.iter()
            .any(|line| line.contains("removed line") && !line.contains("added line"))
    );
}

#[test]
fn narrow_diff_stays_unified() {
    let theme = Theme::dusk();
    let diff = "@@ -1,1 +1,1 @@\n-x\n+y";
    let lines = render_diff(diff, &theme, 24, 60, false);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("-x") && !l.contains("+y")));
    assert!(text.iter().any(|l| l.contains("+y") && !l.contains("-x")));
}

#[test]
fn parse_hunk_header_ignores_a_trailing_heading_with_signs() {
    assert_eq!(
        parse_hunk_header("@@ -1,2 +1,2 @@ fn f() -> i32 {"),
        Some((1, 1))
    );
    assert_eq!(
        parse_hunk_header("@@ -5,1 +5,1 @@ let x = -y;"),
        Some((5, 5))
    );
}

#[test]
fn diff_numbers_stay_correct_after_a_heading_with_an_arrow() {
    let theme = Theme::dusk();
    let diff = "@@ -1,2 +1,2 @@ fn f() -> i32 {\n ctx\n-old\n+new";
    let lines = diff_lines(diff, &theme, 24, 80, false);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("   1    1  ctx")));
    assert!(text.iter().any(|l| l.contains("   2 +new")));
}

#[test]
fn markdown_heading_bullets_and_code_fence() {
    let theme = Theme::dusk();
    let md = "# Title\n\nSome **bold** text.\n\n- one\n- two\n\n```\ncode line\n```";
    let lines = markdown_lines(md, &theme, 40, false);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l == "Title"));
    assert!(text.iter().any(|l| l.contains("• one")));
    assert!(text.iter().any(|l| l.contains("│ code line")));
    assert!(text.iter().any(|l| l.contains("Some bold text.")));
    assert!(!text.iter().any(|l| l.contains("**")));
}

#[test]
fn code_highlighter_splits_keywords_strings_numbers_comments() {
    let theme = Theme::dusk();
    let spans = highlight_code("let x = \"hi\" + 42; // note", &theme);
    let has = |s: &str, style| {
        spans
            .iter()
            .any(|span| span.content.as_ref() == s && span.style == style)
    };
    assert!(has("let", theme.code_keyword));
    assert!(has("\"hi\"", theme.code_string));
    assert!(has("42", theme.code_number));
    assert!(spans.iter().any(|s| s.content.contains("// note")));
}

#[test]
fn code_fence_lines_are_highlighted() {
    let theme = Theme::dusk();
    let lines = markdown_lines("```\nfn main() { let n = 3; }\n```", &theme, 60, false);
    let joined: String = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(joined.contains("fn main"));
}

#[test]
fn inline_bold_produces_multiple_segments_without_markers() {
    let theme = Theme::dusk();
    let segments = parse_inline("a **b** c", Style::default(), &theme);
    assert!(segments.len() >= 3);
    let joined: String = segments.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(joined, "a b c");
}

#[test]
fn span_wrap_respects_width_across_styles() {
    let theme = Theme::dusk();
    let segments = parse_inline(
        "the **quick** brown fox jumps over",
        Style::default(),
        &theme,
    );
    let lines = wrap_segments(&segments, 12, "", "", Style::default());
    for line in &lines {
        assert!(UnicodeWidthStr::width(line.to_string().as_str()) <= 12);
    }
    assert!(lines.len() > 1);
}
