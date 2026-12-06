use crossterm::event::{KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use ellmgate_engine_api::block::MessageBlock;
use ratatui::layout::Rect;
use ratatui::style::Modifier;
use ratatui::text::Line;

use super::{RenderContext, Transcript};
use crate::theme::Theme;

const WIDTH: u16 = 40;

fn ctx() -> RenderContext<'static> {
    RenderContext {
        details: true,
        spinner: "•",
        pending_call_id: None,
        revert_message_id: None,
        diff_wrap: false,
        conceal: false,
        show_thinking: true,
        show_timestamps: false,
    }
}

fn transcript_with(texts: &[&str]) -> Transcript {
    let messages = texts
        .iter()
        .enumerate()
        .map(|(i, text)| {
            crate::test_support::reply(&format!("m{i}"), "s", i as u64 + 1)
                .text(&format!("p{i}"), &text.replace("\\n", "\n"))
                .build()
        })
        .collect();
    Transcript::new("s".into(), messages)
}

fn text_part(id: &str, message_id: &str, text: &str) -> MessageBlock {
    crate::test_support::text_block(id, message_id, "s", &text.replace("\\n", "\n"))
}

fn render(transcript: &mut Transcript, height: u16) -> Vec<Line<'static>> {
    transcript.set_viewport_area(Rect::new(0, 0, WIDTH, height));
    transcript.viewport_lines(WIDTH, height, &Theme::dusk(), &ctx())
}

fn plain(lines: &[Line<'static>]) -> Vec<String> {
    lines.iter().map(|line| line.to_string()).collect()
}

fn row_containing(lines: &[Line<'static>], needle: &str) -> usize {
    plain(lines)
        .iter()
        .position(|line| line.contains(needle))
        .unwrap_or_else(|| panic!("no visible row contains {needle:?}"))
}

fn mouse(kind: MouseEventKind, column: u16, row: u16) -> MouseEvent {
    MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::empty(),
    }
}

fn drag_select_rows(transcript: &mut Transcript, from: usize, to: usize) {
    let from = from as u16 + 1;
    let to = to as u16 + 1;
    transcript.handle_mouse(mouse(MouseEventKind::Down(MouseButton::Left), 1, from));
    transcript.handle_mouse(mouse(
        MouseEventKind::Drag(MouseButton::Left),
        WIDTH - 2,
        to,
    ));
    transcript.handle_mouse(mouse(MouseEventKind::Up(MouseButton::Left), WIDTH - 2, to));
}

fn is_reversed(style: ratatui::style::Style) -> bool {
    style.add_modifier.contains(Modifier::REVERSED)
}

fn highlighted_rows(lines: &[Line<'static>]) -> Vec<String> {
    lines
        .iter()
        .filter_map(|line| {
            let text: String = if is_reversed(line.style) {
                line.to_string()
            } else {
                line.spans
                    .iter()
                    .filter(|span| is_reversed(span.style))
                    .map(|span| span.content.as_ref())
                    .collect()
            };
            let trimmed = text.trim().to_string();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .collect()
}

fn selected_rows(transcript: &Transcript) -> Vec<String> {
    transcript
        .selected_text()
        .unwrap_or_default()
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

#[test]
fn new_output_streamed_during_a_mouse_selection_is_rendered_live() {
    let mut transcript = transcript_with(&["first", "second"]);
    let before = render(&mut transcript, 30);
    let row = row_containing(&before, "first");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 30);
    let selected = transcript.selected_text().expect("selection has text");
    assert!(selected.contains("first"), "{selected:?}");

    transcript.upsert_block(text_part("p_new", "m_new", "streamed after selecting"));
    let after = render(&mut transcript, 30);

    assert!(transcript.selection_active());
    assert!(
        plain(&after)
            .iter()
            .any(|line| line.contains("streamed after selecting")),
        "live output must keep rendering while a selection exists"
    );
    assert_eq!(
        transcript.selected_text().as_deref(),
        Some(selected.as_str())
    );
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn selection_survives_streaming_deltas_to_a_later_message() {
    let mut transcript = transcript_with(&["first", "second"]);
    let before = render(&mut transcript, 30);
    let row = row_containing(&before, "first");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 30);
    let selected = transcript.selected_text().expect("selection has text");

    let mut streamed = String::from("delta");
    for _ in 0..5 {
        streamed.push_str(" more");
        transcript.upsert_block(text_part("p1", "m1", &streamed));
        let lines = render(&mut transcript, 30);
        assert!(plain(&lines).iter().any(|line| line.contains(&streamed)));
        assert_eq!(
            transcript.selected_text().as_deref(),
            Some(selected.as_str())
        );
        assert_eq!(highlighted_rows(&lines), selected_rows(&transcript));
    }
}

#[test]
fn selection_stays_attached_when_content_above_it_grows() {
    let mut transcript = transcript_with(&["first", "second", "third"]);
    let before = render(&mut transcript, 40);
    let row = row_containing(&before, "third");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 40);

    transcript.upsert_block(text_part("p0", "m0", "first\\n\\ngrew\\n\\nabove"));
    let after = render(&mut transcript, 40);

    assert!(plain(&after).iter().any(|line| line.contains("grew")));
    let selected = transcript.selected_text().expect("selection survives");
    assert!(selected.contains("third"), "{selected:?}");
    assert!(!selected.contains("grew"), "{selected:?}");
    assert!(!selected.contains("above"), "{selected:?}");
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn copy_after_appended_output_returns_exactly_the_highlighted_text() {
    let mut transcript = transcript_with(&["alpha", "beta", "gamma"]);
    let before = render(&mut transcript, 40);
    let from = row_containing(&before, "alpha");
    let to = row_containing(&before, "beta");
    drag_select_rows(&mut transcript, from, to);
    render(&mut transcript, 40);

    transcript.upsert_block(text_part("p3", "m3", "delta appended"));
    transcript.upsert_block(text_part("p2", "m2", "gamma rewritten"));
    let after = render(&mut transcript, 40);

    let copied = transcript.selected_text().expect("selection has text");
    assert!(
        copied.contains("alpha") && copied.contains("beta"),
        "{copied:?}"
    );
    assert!(
        !copied.contains("gamma") && !copied.contains("delta"),
        "{copied:?}"
    );
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn content_replaced_under_the_selection_is_shown_live_and_copy_matches_the_highlight() {
    let mut transcript = transcript_with(&["first", "second", "third", "fourth", "fifth"]);
    let before = render(&mut transcript, 40);
    let row = row_containing(&before, "fifth");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 40);

    transcript.upsert_block(text_part("p4", "m4", "replacement streamed content"));
    let after = render(&mut transcript, 40);

    assert!(transcript.selection_active());
    assert!(
        plain(&after)
            .iter()
            .any(|line| line.contains("replacement streamed content"))
    );
    let copied = transcript.selected_text().expect("selection has text");
    assert!(!copied.contains("fifth"), "{copied:?}");
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn selection_is_clamped_when_the_selected_part_shrinks() {
    let mut transcript = transcript_with(&["first", "aaa\\n\\nbbb\\n\\nccc", "third"]);
    let before = render(&mut transcript, 40);
    let row = row_containing(&before, "ccc");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 40);

    transcript.upsert_block(text_part("p1", "m1", "zzz"));
    let after = render(&mut transcript, 40);

    assert!(transcript.selection_active(), "a shrunk block clamps");
    let copied = transcript.selected_text().unwrap_or_default();
    assert!(!copied.contains("ccc"), "{copied:?}");
    assert!(!copied.contains("third"), "{copied:?}");
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn selection_is_cleared_when_its_content_is_removed() {
    let mut transcript = transcript_with(&["first", "second", "third"]);
    let before = render(&mut transcript, 40);
    let row = row_containing(&before, "third");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 40);

    transcript.messages.truncate(2);
    let after = render(&mut transcript, 40);
    assert!(!transcript.selection_active());
    assert!(transcript.selected_text().is_none());
    assert!(highlighted_rows(&after).is_empty());
}

#[test]
fn selection_is_cleared_safely_when_the_transcript_is_reset() {
    let mut transcript = transcript_with(&["first", "second"]);
    transcript.request_selection_mode();
    render(&mut transcript, 40);
    transcript.selection_move_to_top();
    assert!(transcript.selection_active());

    transcript.messages.clear();
    assert!(render(&mut transcript, 40).is_empty());
    assert!(!transcript.selection_active());
    assert!(transcript.selected_text().is_none());
}

#[test]
fn viewport_stays_put_during_a_selection_and_resumes_following_afterwards() {
    let mut transcript = transcript_with(&["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"]);
    render(&mut transcript, 8);
    transcript.request_selection_mode();
    let before = render(&mut transcript, 8);
    let selected = transcript.selected_text().expect("selection has text");

    for i in 0..3 {
        transcript.upsert_block(text_part(&format!("pn{i}"), &format!("mn{i}"), "appended"));
    }
    let after = render(&mut transcript, 8);

    assert_eq!(
        plain(&before),
        plain(&after),
        "the viewport must not scroll away from an active selection"
    );
    assert_eq!(
        transcript.selected_text().as_deref(),
        Some(selected.as_str())
    );

    transcript.exit_selection_mode();
    let live = render(&mut transcript, 8);
    assert!(
        plain(&live).iter().any(|line| line.contains("appended")),
        "ending a selection made while following returns to the live bottom"
    );
}

#[test]
fn ending_a_selection_made_while_scrolled_up_keeps_the_viewport_where_it_was() {
    let mut transcript = transcript_with(&["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"]);
    render(&mut transcript, 8);
    transcript.scroll_up(4);
    let scrolled = render(&mut transcript, 8);
    let row = row_containing(&scrolled, "m-");
    drag_select_rows(&mut transcript, row, row);
    render(&mut transcript, 8);

    transcript.upsert_block(text_part("pn", "mn", "appended"));
    render(&mut transcript, 8);
    transcript.exit_selection_mode();
    let after = render(&mut transcript, 8);
    assert_eq!(plain(&scrolled), plain(&after));
}

#[test]
fn keyboard_selection_keeps_rendering_live_output() {
    let mut transcript = transcript_with(&["first", "second"]);
    transcript.request_selection_mode();
    render(&mut transcript, 30);
    transcript.selection_move_to_top();
    let selected = transcript.selected_text().expect("selection has text");
    assert!(selected.contains("first") && selected.contains("second"));

    transcript.upsert_block(text_part("p_new", "m_new", "streamed while selecting"));
    let after = render(&mut transcript, 30);

    assert!(transcript.selection_active());
    assert!(
        plain(&after)
            .iter()
            .any(|line| line.contains("streamed while selecting"))
    );
    assert_eq!(
        transcript.selected_text().as_deref(),
        Some(selected.as_str())
    );
    assert_eq!(highlighted_rows(&after), selected_rows(&transcript));
}

#[test]
fn keyboard_selection_cursor_reaches_content_above_the_viewport_and_scrolls_to_it() {
    let mut transcript = transcript_with(&["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"]);
    transcript.request_selection_mode();
    render(&mut transcript, 8);
    assert!(transcript.top_offset() > 0);

    transcript.selection_move_to_top();
    let lines = render(&mut transcript, 8);
    assert_eq!(transcript.top_offset(), 0);
    let (start, end) = transcript.selection_range().expect("range");
    assert_eq!(start, 0);
    assert_eq!(end, transcript.content_total() - 1);
    let copied = transcript.selected_text().expect("selection has text");
    assert!(
        copied.contains("m-a") && copied.contains("m-f"),
        "{copied:?}"
    );
    assert!(plain(&lines).iter().any(|line| line.contains("m-a")));
}

#[test]
fn wheel_scrolls_while_a_keyboard_selection_is_active() {
    let mut transcript = transcript_with(&["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"]);
    transcript.request_selection_mode();
    render(&mut transcript, 8);
    let top = transcript.top_offset();
    assert!(transcript.handle_mouse(mouse(MouseEventKind::ScrollUp, 5, 3)));
    render(&mut transcript, 8);
    assert_eq!(transcript.top_offset(), top - 3);
    assert!(transcript.selection_active());
}

#[test]
fn requesting_selection_mode_starts_a_selection_on_the_next_viewport_lines_call() {
    let mut transcript = transcript_with(&["first", "second", "third"]);
    assert!(!transcript.selection_active());
    transcript.request_selection_mode();
    assert!(
        !transcript.selection_active(),
        "not active until the next viewport_lines() call"
    );
    render(&mut transcript, 22);
    assert!(transcript.selection_active());
}

#[test]
fn selection_starts_anchored_at_the_bottom_visible_row() {
    let mut transcript = transcript_with(&["first", "second", "third"]);
    transcript.request_selection_mode();
    render(&mut transcript, 22);
    let last = transcript.content_total() - 1;
    assert_eq!(transcript.selection_range(), Some((last, last)));
}

#[test]
fn selection_move_extends_the_range_from_the_fixed_anchor_and_clamps_at_the_transcript_boundaries()
{
    let mut transcript = transcript_with(&["first", "second", "third"]);
    transcript.request_selection_mode();
    render(&mut transcript, 22);
    let last = transcript.content_total() - 1;

    transcript.selection_move_to_top();
    assert_eq!(transcript.selection_range(), Some((0, last)));
    transcript.selection_move(-100);
    assert_eq!(transcript.selection_range(), Some((0, last)));
    transcript.selection_move_to_bottom();
    assert_eq!(transcript.selection_range(), Some((last, last)));
    transcript.selection_move(100);
    assert_eq!(transcript.selection_range(), Some((last, last)));
}

#[test]
fn selected_text_joins_the_lines_in_range_with_newlines() {
    let mut transcript = transcript_with(&["alpha message"]);
    transcript.request_selection_mode();
    let lines = render(&mut transcript, 22);
    transcript.selection_move_to_top();
    let text = transcript.selected_text().expect("selection has text");
    assert!(text.contains("alpha message"), "{text:?}");
    assert_eq!(text.lines().count(), lines.len());
}

#[test]
fn exit_selection_mode_clears_the_selection_and_any_pending_request() {
    let mut transcript = transcript_with(&["first"]);
    transcript.request_selection_mode();
    render(&mut transcript, 22);
    assert!(transcript.selection_active());
    transcript.exit_selection_mode();
    assert!(!transcript.selection_active());
    assert!(transcript.selected_text().is_none());
    render(&mut transcript, 22);
    assert!(
        !transcript.selection_active(),
        "no pending selection request survives exit"
    );
}

#[test]
fn mouse_selection_scrolls_across_the_session_with_the_wheel() {
    let mut transcript = transcript_with(&["first", "second", "third", "fourth", "fifth"]);
    transcript.set_viewport_area(Rect::new(10, 4, 40, 6));
    transcript.scroll_to_top();
    transcript.viewport_lines(40, 6, &Theme::dusk(), &ctx());
    assert!(transcript.handle_mouse(mouse(MouseEventKind::Down(MouseButton::Left), 11, 6)));
    transcript.viewport_lines(40, 6, &Theme::dusk(), &ctx());
    for _ in 0..4 {
        transcript.handle_mouse(mouse(MouseEventKind::ScrollDown, 15, 6));
        transcript.viewport_lines(40, 6, &Theme::dusk(), &ctx());
    }
    transcript.handle_mouse(mouse(MouseEventKind::Drag(MouseButton::Left), 20, 8));
    transcript.handle_mouse(mouse(MouseEventKind::Up(MouseButton::Left), 20, 8));
    let selected = transcript.selected_text().expect("selection has text");
    assert!(selected.contains("first"), "{selected}");
    assert!(selected.contains("fifth"), "{selected}");
}

#[test]
fn dragging_above_the_transcript_scrolls_and_resize_cancels_selection() {
    let mut transcript = transcript_with(&["first", "second", "third", "fourth"]);
    transcript.set_viewport_area(Rect::new(10, 4, 40, 6));
    transcript.viewport_lines(40, 6, &Theme::dusk(), &ctx());
    assert!(!transcript.handle_mouse(mouse(MouseEventKind::Down(MouseButton::Left), 10, 6)));
    assert!(!transcript.selection_active());
    transcript.handle_mouse(mouse(MouseEventKind::Down(MouseButton::Left), 11, 8));
    transcript.viewport_lines(40, 6, &Theme::dusk(), &ctx());
    let top = transcript.top_offset();
    transcript.handle_mouse(mouse(MouseEventKind::Drag(MouseButton::Left), 11, 3));
    assert_eq!(transcript.top_offset(), top - 1);
    transcript.set_viewport_area(Rect::new(10, 4, 30, 6));
    assert!(!transcript.selection_active());
    assert!(transcript.selected_text().is_none());
}

#[test]
fn a_click_without_a_drag_does_not_leave_a_selection_behind() {
    let mut transcript = transcript_with(&["hello"]);
    transcript.set_viewport_area(Rect::new(0, 0, 40, 10));
    transcript.viewport_lines(40, 10, &Theme::dusk(), &ctx());
    transcript.handle_mouse(mouse(MouseEventKind::Down(MouseButton::Left), 2, 2));
    transcript.viewport_lines(40, 10, &Theme::dusk(), &ctx());
    transcript.handle_mouse(mouse(MouseEventKind::Up(MouseButton::Left), 2, 2));
    assert!(!transcript.selection_active());
}
