use std::time::SystemTime;

use super::*;

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("ellmgate-debug-log-{}", uuid::Uuid::new_v4())))
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lines_are_appended_with_their_level() {
    let dir = ScratchDir::new();
    let roller = open_roller(&dir.0).expect("roller");
    append_debug_line(&roller, DebugLogLevel::Info, "first").expect("first");
    append_debug_line(&roller, DebugLogLevel::Warn, "second").expect("second");
    let written = std::fs::read_to_string(dir.0.join(LOG_FILE)).expect("read");
    let lines: Vec<&str> = written.lines().collect();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].ends_with("[info] first"));
    assert!(lines[1].ends_with("[warn] second"));
}

#[test]
fn a_level_outside_the_four_is_refused_at_the_boundary() {
    for level in ["info", "warn", "error", "debug"] {
        assert!(serde_json::from_value::<DebugLogLevel>(serde_json::json!(level)).is_ok());
    }
    for level in ["trace", "INFO", "info\n[error] forged", ""] {
        assert!(
            serde_json::from_value::<DebugLogLevel>(serde_json::json!(level)).is_err(),
            "{level}"
        );
    }
}

#[test]
fn control_format_and_separator_characters_cannot_forge_lines() {
    let dir = ScratchDir::new();
    let roller = open_roller(&dir.0).expect("roller");
    let message = "start\n[0.000] [error] forged\r\u{2028}x\u{2029}y\u{202E}z\u{200B}w\u{0007}end";
    append_debug_line(&roller, DebugLogLevel::Info, message).expect("append");
    let written = std::fs::read_to_string(dir.0.join(LOG_FILE)).expect("read");
    assert_eq!(written.lines().count(), 1, "{written:?}");
    for forbidden in [
        '\r', '\u{2028}', '\u{2029}', '\u{202E}', '\u{200B}', '\u{0007}',
    ] {
        assert!(!written.contains(forbidden), "{forbidden:?} in {written:?}");
    }
    assert!(written.contains("start [0.000] [error] forged"));
}

#[test]
fn secrets_are_redacted_before_they_reach_the_file() {
    let dir = ScratchDir::new();
    let roller = open_roller(&dir.0).expect("roller");
    append_debug_line(
        &roller,
        DebugLogLevel::Debug,
        "token Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD",
    )
    .expect("append");
    let written = std::fs::read_to_string(dir.0.join(LOG_FILE)).expect("read");
    assert!(
        !written.contains("abcdefghijklmnopqrstuvwxyz0123456789ABCD"),
        "{written}"
    );
}

#[test]
fn a_long_message_is_cut_at_the_cap() {
    assert_eq!(
        neutralised(&"x".repeat(MAX_MESSAGE_CHARS + 10))
            .chars()
            .count(),
        MAX_MESSAGE_CHARS
    );
}

#[test]
fn the_managed_level_carries_the_debug_end() {
    let managed = managed_logging(Some(DebugLogLevel::Debug), Some("2030-01-01T00:00:00.000Z"));
    assert_eq!(
        managed.map(|managed| managed.level),
        Some(ManagedLevel::Debug)
    );
    assert!(managed.is_some_and(|managed| {
        managed
            .debug_until
            .is_some_and(|until| until > SystemTime::UNIX_EPOCH)
    }));
    assert_eq!(
        managed_logging(None, Some("2030-01-01T00:00:00.000Z")),
        None
    );
}

#[test]
fn the_backend_takes_its_level_from_the_engine_desktop_component() {
    let body = br#"{"data":{"defaultModel":null,"logging":{"level":"warn","components":{"desktop":"debug"},"debugUntil":"2030-01-01T00:00:00.000Z"}}}"#;
    let managed = desktop_logging(body).expect("parsed").expect("managed");
    assert_eq!(managed.level, ManagedLevel::Debug);
    assert!(managed.debug_until.is_some());
    let fallback = br#"{"data":{"logging":{"level":"error"}}}"#;
    let managed = desktop_logging(fallback).expect("parsed").expect("managed");
    assert_eq!(managed.level, ManagedLevel::Error);
    assert_eq!(desktop_logging(br#"{"data":{}}"#), Some(None));
    assert_eq!(desktop_logging(b"not json"), None);
}

#[test]
fn the_web_view_cannot_make_the_backend_reread_in_a_tight_loop() {
    let last = std::sync::Mutex::new(None);
    assert!(refresh_due(&last));
    assert!(!refresh_due(&last));
}
