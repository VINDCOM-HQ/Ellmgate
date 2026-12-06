use super::*;

const HOSTILE: &str = "<img src=x onerror=\"alert(1)\"> \u{1b}[31mred\u{1b}[0m \u{1b}]0;owned\u{1b}\\ \u{1b}]8;;https://evil.test\u{7}link\u{1b}]8;;\u{7} \u{202e}RTL\u{202c} tab\there\r\nnext \u{0}\u{7}\u{9b}2Jend";

#[test]
fn ordinary_text_is_kept() {
    assert_eq!(
        plain_text("Blocked by organisation policy", REFUSAL_TEXT_LIMIT).as_deref(),
        Some("Blocked by organisation policy")
    );
}

#[test]
fn blank_text_or_only_escapes_is_nothing() {
    assert_eq!(plain_text("", REFUSAL_TEXT_LIMIT), None);
    assert_eq!(plain_text(" \n\t\u{1b}[0m ", REFUSAL_TEXT_LIMIT), None);
}

#[test]
fn escapes_controls_and_direction_overrides_are_dropped_and_markup_stays_literal() {
    let text = plain_text(HOSTILE, REFUSAL_TEXT_LIMIT).expect("text");
    assert_eq!(
        text,
        "<img src=x onerror=\"alert(1)\"> red link RTL tab here next end"
    );
    assert!(
        !text
            .chars()
            .any(|ch| ch.is_control() || ch == '\u{202e}' || ch == '\u{202c}'),
        "{text:?}"
    );
}

#[test]
fn long_text_is_capped_on_a_character_boundary_with_an_ellipsis() {
    let long = format!("{}tail", "🔒".repeat(REFUSAL_TEXT_LIMIT));
    let text = plain_text(&long, REFUSAL_TEXT_LIMIT).expect("text");
    assert_eq!(text.chars().count(), REFUSAL_TEXT_LIMIT + 1);
    assert!(text.ends_with('…'));
    assert!(!text.contains("tail"));
}

#[test]
fn a_huge_hostile_reason_stays_bounded() {
    let huge = format!("{}{}", "\u{1b}[31m".repeat(50_000), "x".repeat(1_000_000));
    let text = plain_text(&huge, REFUSAL_TEXT_LIMIT).unwrap_or_default();
    assert!(text.chars().count() <= REFUSAL_TEXT_LIMIT + 1);
    assert!(!text.contains('\u{1b}'));
}

#[test]
fn a_smaller_limit_is_honoured() {
    assert_eq!(plain_text("abcdefgh", 4).as_deref(), Some("abcd…"));
}
