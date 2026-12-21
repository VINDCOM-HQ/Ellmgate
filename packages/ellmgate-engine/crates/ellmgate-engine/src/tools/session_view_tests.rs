use super::*;

#[test]
fn a_view_request_cannot_run_a_command_or_write_a_file() {
    assert!(execute(&json!({ "view": "terminal" })).is_ok());
    assert!(execute(&json!({ "view": "text" })).is_err());
    assert!(execute(&json!({ "view": "terminal", "command": "echo test" })).is_err());
    assert!(execute(&json!({ "view": "text", "url": "file:///tmp/test" })).is_err());
}

#[test]
fn browser_actions_request_user_shared_context() {
    for action in ["capture", "inspect"] {
        let request = execute(&json!({ "view": "browser", "action": action })).unwrap();
        assert!(request.output.contains("send a message"));
    }
    assert!(execute(&json!({ "view": "browser", "action": "click" })).is_err());
    assert!(execute(&json!({ "view": "terminal", "action": "capture" })).is_err());
    assert!(
        execute(&json!({ "view": "browser", "action": "capture", "url": "https://example.com" }))
            .is_err()
    );
}

#[test]
fn browsing_accepts_websites_and_requires_user_action() {
    for url in [
        "https://example.com/app",
        "http://localhost:5173/app",
        "http://127.0.0.1:5173/app",
        "https://[::1]:4443/app?test=true",
    ] {
        let result = execute(&json!({ "view": "browser", "url": url })).unwrap();
        assert!(result.output.contains("must open"));
    }
    for url in [
        "http://127.0.0.1:0",
        "http://127.0.0.1:5173@example.test/",
        "file:///tmp/test",
    ] {
        assert!(
            execute(&json!({ "view": "browser", "url": url })).is_err(),
            "{url}"
        );
    }
}
