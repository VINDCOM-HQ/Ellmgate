use tokio_tungstenite::tungstenite::protocol::Message;

use super::*;

#[test]
fn a_multibyte_character_split_across_frames_is_held_back_until_complete() {
    let mut decoder = Utf8Stream::default();
    assert_eq!(decoder.push(&[0xC3]), "");
    assert_eq!(decoder.push(&[0xA9, b'!']), "é!");
}

#[test]
fn plain_ascii_passes_straight_through() {
    let mut decoder = Utf8Stream::default();
    assert_eq!(decoder.push(b"hello"), "hello");
}

#[test]
fn invalid_bytes_become_replacement_characters() {
    let mut decoder = Utf8Stream::default();
    assert_eq!(decoder.push(&[b'a', 0xFF, b'b']), "a\u{FFFD}b");
}

#[test]
fn input_travels_as_a_binary_frame() {
    assert_eq!(
        input_frame(String::from("ls -la\n")),
        Message::Binary(b"ls -la\n".to_vec())
    );
}

#[test]
fn binary_frames_are_terminal_output() {
    let mut decoder = Utf8Stream::default();
    assert!(matches!(
        output_of(Message::Binary(b"$ ".to_vec()), &mut decoder),
        Some(PtyOutput::Data(text)) if text == "$ "
    ));
    assert!(output_of(Message::Binary(vec![0xE2, 0x82]), &mut decoder).is_none());
    assert!(matches!(
        output_of(Message::Binary(vec![0xAC]), &mut decoder),
        Some(PtyOutput::Data(text)) if text == "€"
    ));
}

#[test]
fn the_exited_control_message_reports_the_exit_code() {
    let mut decoder = Utf8Stream::default();
    assert!(matches!(
        output_of(
            Message::Text(String::from(r#"{"type":"exited","exitCode":3}"#)),
            &mut decoder
        ),
        Some(PtyOutput::Exited(3))
    ));
}

#[test]
fn an_unknown_control_message_is_ignored_and_a_close_ends_the_stream() {
    let mut decoder = Utf8Stream::default();
    assert!(
        output_of(
            Message::Text(String::from(r#"{"type":"renamed"}"#)),
            &mut decoder
        )
        .is_none()
    );
    assert!(matches!(
        output_of(Message::Close(None), &mut decoder),
        Some(PtyOutput::Closed)
    ));
}
