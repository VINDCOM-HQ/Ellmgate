use serde_json::json;

use super::*;

fn context(session_id: &str) -> ToolContext {
    ToolContext {
        session_id: session_id.to_string(),
        message_id: String::from("msg_0123456789abABCDEFGHIJ0123"),
        worktree: String::new(),
        cwd: String::new(),
        directory: String::new(),
    }
}

#[test]
fn todos_are_never_written_under_a_malformed_session_key() {
    let overlong = format!("ses_{}", "a".repeat(4096));
    for session_id in [
        "",
        "..",
        "../todo",
        "a\\b",
        "NUL",
        "ses_0123456789abABCDEFGHIJ01\u{0}3",
        "ses\u{ff3f}0123456789abABCDEFGHIJ0123",
        overlong.as_str(),
    ] {
        let error = execute(&json!({ "todos": [] }), &context(session_id))
            .expect_err("a malformed session key must be refused");
        assert_eq!(error.to_string(), "sessionId is not a valid identifier");
    }
}
