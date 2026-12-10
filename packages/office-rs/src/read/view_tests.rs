use std::time::{Duration, Instant};

use super::{MAX_ITEM_CHARS, View, split_at_width};

#[test]
fn a_short_item_is_one_line() {
    let mut view = View::new(None);
    view.item("p1", "hello world");
    assert_eq!(view.finish("hint"), "p1  hello world");
}

#[test]
fn long_text_wraps_at_a_space_in_the_second_half_of_the_width() {
    let text = format!("{} {}", "a".repeat(30), "b".repeat(30));
    assert_eq!(
        split_at_width(&text, 40),
        ("a".repeat(30).as_str(), "b".repeat(30).as_str())
    );
    let solid = "c".repeat(50);
    assert_eq!(split_at_width(&solid, 40), (&solid[..40], &solid[40..]));
    assert_eq!(split_at_width("short", 40), ("short", ""));
}

#[test]
fn wrapping_respects_multibyte_characters() {
    let text = "é".repeat(100);
    let (head, rest) = split_at_width(&text, 40);
    assert_eq!(head.chars().count(), 40);
    assert_eq!(rest.chars().count(), 60);
}

#[test]
fn an_item_is_cut_at_the_character_limit_and_says_so() {
    let mut view = View::new(None);
    view.item("p1", &"x".repeat(MAX_ITEM_CHARS * 2));
    let shown = view.finish("hint");
    let kept: usize = shown
        .lines()
        .filter(|line| !line.contains("not shown"))
        .map(|line| line.trim_start_matches("p1").trim().len())
        .sum();
    assert_eq!(kept, MAX_ITEM_CHARS);
    assert!(shown.ends_with("the rest is not shown]"), "{shown}");
}

#[test]
fn a_ten_megabyte_line_finishes_quickly() {
    let text = "word ".repeat(2 * 1024 * 1024);
    let started = Instant::now();
    let mut view = View::new(None);
    view.item("p1", &text);
    let shown = view.finish("hint");
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
    assert!(shown.contains("not shown"));
}

#[test]
fn a_full_view_stops_wrapping_at_once() {
    let mut view = View::new(Some(3));
    let started = Instant::now();
    view.item("p1", &"y".repeat(10 * 1024 * 1024));
    view.item("p2", "second item");
    assert!(view.full());
    assert!(started.elapsed() < Duration::from_secs(2));
    let shown = view.finish("narrow the range");
    assert_eq!(shown.lines().count(), 4);
    assert!(!shown.contains("second item"));
    assert!(shown.ends_with("[view stopped after 3 lines; narrow the range]"));
}
