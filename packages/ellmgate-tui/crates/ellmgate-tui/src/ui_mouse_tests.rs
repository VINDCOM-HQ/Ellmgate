use crossterm::event::{Event, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use ratatui::{Terminal, backend::TestBackend, style::Modifier};

use crate::state::{AppEvent, AppState, Effect};
use crate::transcript::Transcript;

fn reply(id: &str, block_id: &str, text: &str) -> serde_json::Value {
    serde_json::json!({
        "id": id, "role": "assistant", "sessionId": "s", "order": 1, "createdAt": "1970-01-01T00:00:00.000Z",
        "parentId": "", "providerId": "", "modelId": "", "mode": "", "agent": "",
        "workingDirectory": {"cwd": "", "root": ""}, "cost": 0,
        "usage": {"inputTokens": 0, "outputTokens": 0, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0},
        "blocks": [text_block(id, block_id, text)]
    })
}

fn text_block(message_id: &str, block_id: &str, text: &str) -> serde_json::Value {
    serde_json::json!({
        "id": block_id, "type": "text", "messageId": message_id, "sessionId": "s", "order": 1, "text": text
    })
}

fn block(value: serde_json::Value) -> ellmgate_client::api::block::MessageBlock {
    ellmgate_client::api::block::MessageBlock::from_value(value).unwrap()
}

#[test]
fn rendered_mouse_selection_and_right_click_copy_match_with_and_without_sidebar() {
    for width in [80, 140] {
        let messages =
            serde_json::from_value(serde_json::json!([reply("m1", "p1", "abcdef")])).unwrap();
        let mut app = AppState::new();
        app.transcript = Some(Transcript::new("s".into(), messages));
        let mut terminal = Terminal::new(TestBackend::new(width, 30)).unwrap();
        terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
        let buffer = terminal.backend().buffer();
        let (column, row) = (0..30)
            .find_map(|row| {
                (0..width.saturating_sub(6)).find_map(|column| {
                    let text: String = (column..column + 6)
                        .map(|x| buffer[(x, row)].symbol())
                        .collect();
                    (text == "abcdef").then_some((column, row))
                })
            })
            .expect("rendered transcript text");
        for (kind, x) in [
            (MouseEventKind::Down(MouseButton::Left), column + 1),
            (MouseEventKind::Drag(MouseButton::Left), column + 3),
            (MouseEventKind::Up(MouseButton::Left), column + 3),
        ] {
            app.apply(AppEvent::Input(Event::Mouse(MouseEvent {
                kind,
                column: x,
                row,
                modifiers: KeyModifiers::empty(),
            })));
            terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
        }
        let buffer = terminal.backend().buffer();
        for x in column..column + 6 {
            assert_eq!(
                buffer[(x, row)].modifier.contains(Modifier::REVERSED),
                (column + 1..=column + 3).contains(&x)
            );
        }
        let effect = app.apply(AppEvent::Input(Event::Mouse(MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Right),
            column: column + 2,
            row,
            modifiers: KeyModifiers::empty(),
        })));
        assert!(matches!(effect, Some(Effect::CopyToClipboard { text }) if text == "bcd"));
    }
}

#[test]
fn rendered_mouse_selection_stays_highlighted_while_new_output_streams_in() {
    let messages =
        serde_json::from_value(serde_json::json!([reply("m1", "p1", "abcdef")])).unwrap();
    let mut app = AppState::new();
    app.transcript = Some(Transcript::new("s".into(), messages));
    let mut terminal = Terminal::new(TestBackend::new(80, 30)).unwrap();
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    let find = |buffer: &ratatui::buffer::Buffer, needle: &str| {
        (0..30).find_map(|row| {
            (0..80u16.saturating_sub(needle.len() as u16)).find_map(|column| {
                let text: String = (column..column + needle.len() as u16)
                    .map(|x| buffer[(x, row)].symbol())
                    .collect();
                (text == needle).then_some((column, row))
            })
        })
    };
    let (column, row) = find(terminal.backend().buffer(), "abcdef").expect("rendered text");
    for (kind, x) in [
        (MouseEventKind::Down(MouseButton::Left), column + 1),
        (MouseEventKind::Drag(MouseButton::Left), column + 3),
        (MouseEventKind::Up(MouseButton::Left), column + 3),
    ] {
        app.apply(AppEvent::Input(Event::Mouse(MouseEvent {
            kind,
            column: x,
            row,
            modifiers: KeyModifiers::empty(),
        })));
        terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    }
    let part = block(text_block("m2", "p2", "streamedlater"));
    app.transcript.as_mut().unwrap().upsert_block(part);
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert!(find(buffer, "streamedlater").is_some());
    assert_eq!(find(buffer, "abcdef"), Some((column, row)));
    for x in column..column + 6 {
        assert_eq!(
            buffer[(x, row)].modifier.contains(Modifier::REVERSED),
            (column + 1..=column + 3).contains(&x)
        );
    }
    let effect = app.apply(AppEvent::Input(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Right),
        column: column + 2,
        row,
        modifiers: KeyModifiers::empty(),
    })));
    assert!(matches!(effect, Some(Effect::CopyToClipboard { text }) if text == "bcd"));
}

fn find_text(buffer: &ratatui::buffer::Buffer, needle: &str) -> Option<(u16, u16)> {
    let area = buffer.area;
    let width = needle.chars().count() as u16;
    (0..area.height).find_map(|row| {
        (0..area.width.saturating_sub(width)).find_map(|column| {
            let text: String = (column..column + width)
                .map(|x| buffer[(x, row)].symbol())
                .collect();
            (text == needle).then_some((column, row))
        })
    })
}

#[test]
fn jump_to_live_button_appears_when_scrolled_up_and_returns_to_the_bottom_when_clicked() {
    let messages: Vec<serde_json::Value> = (0..30)
        .map(|index| {
            let mut message = reply(
                &format!("m{index}"),
                &format!("p{index}"),
                &format!("line{index}"),
            );
            message["order"] = serde_json::json!(index + 1);
            message
        })
        .collect();
    let mut app = AppState::new();
    app.transcript = Some(Transcript::new(
        "s".into(),
        serde_json::from_value(serde_json::Value::Array(messages)).unwrap(),
    ));
    let mut terminal = Terminal::new(TestBackend::new(80, 30)).unwrap();
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    assert!(find_text(terminal.backend().buffer(), "Jump to live").is_none());

    app.transcript.as_mut().unwrap().scroll_up(10);
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    assert!(find_text(terminal.backend().buffer(), "Jump to live").is_some());

    let part = block(text_block("mlate", "late", "streamedlater"));
    app.transcript.as_mut().unwrap().upsert_block(part);
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert!(find_text(buffer, "streamedlater").is_none());
    let (column, row) = find_text(buffer, "New output").expect("unseen output label");

    app.apply(AppEvent::Input(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: column + 1,
        row,
        modifiers: KeyModifiers::empty(),
    })));
    terminal.draw(|frame| super::draw(frame, &mut app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert!(find_text(buffer, "streamedlater").is_some());
    assert!(find_text(buffer, "jump to live").is_none());
    assert!(!app.transcript.as_ref().unwrap().is_scrolled_up());
}
