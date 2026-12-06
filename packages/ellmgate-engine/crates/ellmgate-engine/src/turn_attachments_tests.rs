use base64::Engine as _;
use serde_json::{Value, json};

use super::*;

const PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];

fn encoded(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn image(name: &str) -> Value {
    json!({
        "type": "file",
        "mime": "image/png",
        "filename": name,
        "url": format!("data:image/png;base64,{}", encoded(PNG)),
    })
}

fn user(parts: Value) -> Value {
    json!({ "info": { "role": "user" }, "parts": parts })
}

fn assistant(text: &str) -> Value {
    json!({ "info": { "role": "assistant" }, "parts": [{ "type": "text", "text": text }] })
}

fn turn_attachments(history: &[Value]) -> Result<Vec<Value>, AttachmentRefusal> {
    let latest = history.iter().rposition(is_user);
    turn_files(history).map(|files| {
        latest
            .and_then(|index| files.by_message.get(index).cloned())
            .unwrap_or_default()
    })
}

fn refused(history: &[Value]) -> Option<&'static str> {
    turn_attachments(history)
        .err()
        .map(|refusal| refusal.message())
}

fn names(files: &[Value]) -> Vec<&str> {
    files
        .iter()
        .map(|file| file["filename"].as_str().unwrap_or_default())
        .collect()
}

fn sized_image(name: &str, size: usize) -> Value {
    let bytes = [PNG, &vec![0u8; size - PNG.len()]].concat();
    json!({
        "type": "file",
        "mime": "image/png",
        "filename": name,
        "url": format!("data:image/png;base64,{}", encoded(&bytes)),
    })
}

#[test]
fn the_latest_user_messages_inline_files_become_gateway_attachments() {
    let history = vec![user(json!([
        { "type": "text", "text": "Describe it" },
        image("shot.png"),
        {
            "type": "file",
            "mime": "application/pdf",
            "filename": "report.pdf",
            "url": format!("data:application/pdf;base64,{}", encoded(b"%PDF-1.4 conformance")),
        }
    ]))];
    assert_eq!(
        turn_attachments(&history).ok(),
        Some(vec![
            json!({ "filename": "shot.png", "mimeType": "image/png", "dataBase64": encoded(PNG) }),
            json!({
                "filename": "report.pdf",
                "mimeType": "application/pdf",
                "dataBase64": encoded(b"%PDF-1.4 conformance"),
            }),
        ])
    );
}

#[test]
fn the_attachments_stay_with_their_turn_while_its_tool_steps_run() {
    let history = vec![
        user(json!([{ "type": "text", "text": "Describe it" }, image("shot.png")])),
        json!({
            "info": { "role": "assistant" },
            "parts": [{
                "type": "tool",
                "callId": "call_1",
                "tool": "read",
                "state": { "status": "completed", "input": {}, "output": "x" }
            }]
        }),
    ];
    assert_eq!(
        turn_attachments(&history).map(|found| found.len()).ok(),
        Some(1)
    );
}

#[test]
fn an_earlier_turns_attachments_stay_on_the_message_they_were_attached_to() {
    let history = vec![
        user(json!([{ "type": "text", "text": "Describe it" }, image("shot.png")])),
        assistant("A blue square."),
        user(json!([{ "type": "text", "text": "Thanks" }])),
    ];
    let files = turn_files(&history).unwrap_or_else(|refusal| panic!("{refusal:?}"));
    assert_eq!(names(&files.by_message[0]), vec!["shot.png"]);
    assert!(files.by_message[1].is_empty());
    assert!(files.by_message[2].is_empty());
    assert_eq!(files.omitted, 0);
}

#[test]
fn over_the_gateway_ceiling_the_oldest_earlier_attachments_are_left_out() {
    let earlier: Vec<Value> = (0..MAX_ATTACHMENT_COUNT)
        .map(|n| image(&format!("old-{n}.png")))
        .collect();
    let history = vec![
        user(Value::Array(earlier)),
        assistant("Seen."),
        user(json!([image("new.png")])),
    ];
    let files = turn_files(&history).unwrap_or_else(|refusal| panic!("{refusal:?}"));
    assert_eq!(names(&files.by_message[2]), vec!["new.png"]);
    assert_eq!(files.by_message[0].len(), MAX_ATTACHMENT_COUNT - 1);
    assert!(!names(&files.by_message[0]).contains(&"old-0.png"));
    assert_eq!(files.omitted, 1);
}

#[test]
fn once_an_earlier_file_does_not_fit_every_older_one_is_left_out() {
    let history = vec![
        user(json!([image("oldest-small.png")])),
        user(json!([sized_image(
            "newer-large.png",
            MAX_ATTACHMENT_BYTES
        )])),
        user(json!([
            sized_image("a.png", MAX_ATTACHMENT_BYTES),
            sized_image("b.png", MAX_ATTACHMENT_BYTES)
        ])),
    ];
    let files = turn_files(&history).unwrap_or_else(|refusal| panic!("{refusal:?}"));
    assert_eq!(names(&files.by_message[2]), vec!["a.png", "b.png"]);
    assert_eq!(names(&files.by_message[1]), vec!["newer-large.png"]);
    assert!(files.by_message[0].is_empty());
    assert_eq!(files.omitted, 1);
}

#[test]
fn an_earlier_file_the_gateway_would_refuse_is_left_out_rather_than_refusing_the_turn() {
    let history = vec![
        user(json!([{
            "type": "file",
            "mime": "application/zip",
            "filename": "bundle.zip",
            "url": format!("data:application/zip;base64,{}", encoded(b"PK")),
        }, {
            "type": "file",
            "mime": "image/png",
            "filename": "broken.png",
            "url": "data:image/png;base64,%%%",
        }])),
        assistant("Refused."),
        user(json!([{ "type": "text", "text": "Never mind" }])),
    ];
    let files = turn_files(&history).unwrap_or_else(|refusal| panic!("{refusal:?}"));
    assert!(files.by_message.iter().all(Vec::is_empty));
    assert_eq!(files.omitted, 2);
}

#[test]
fn each_carried_file_reaches_the_gateway_on_its_own_message() {
    let history = vec![
        user(json!([{ "type": "text", "text": "Describe it" }, image("shot.png")])),
        assistant("A blue square."),
        user(json!([{
            "type": "file",
            "mime": "text/markdown",
            "filename": "notes.md",
            "url": format!("data:text/markdown;base64,{}", encoded(b"# notes")),
        }])),
    ];
    let files = turn_files(&history).unwrap_or_else(|refusal| panic!("{refusal:?}"));
    let sent = crate::messages::to_gateway_messages_with_files(&history, &files.by_message);
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0]["content"], "Describe it");
    assert_eq!(sent[0]["attachments"][0]["filename"], "shot.png");
    assert!(sent[1].get("attachments").is_none());
    assert_eq!(sent[2]["role"], "user");
    assert_eq!(sent[2]["attachments"][0]["filename"], "notes.md");
    assert!(
        crate::messages::to_gateway_messages(&history)
            .iter()
            .all(|message| message.get("attachments").is_none())
    );
}

#[test]
fn file_mentions_by_path_are_left_to_the_engine_tools() {
    let history = vec![user(json!([
        { "type": "text", "text": "Look at @src/main.rs" },
        { "type": "file", "mime": "text/plain", "filename": "main.rs", "url": "file:///repo/src/main.rs" },
        { "type": "file", "mime": "application/x-directory", "filename": "src", "url": "file:///repo/src" }
    ]))];
    assert_eq!(turn_attachments(&history).ok(), Some(Vec::new()));
}

#[test]
fn an_inline_text_file_is_sent_for_the_gateway_to_inline() {
    let history = vec![user(json!([{
        "type": "file",
        "mime": "text/markdown; charset=utf-8",
        "filename": "notes.md",
        "url": format!("data:text/markdown;base64,{}", encoded(b"# notes")),
    }]))];
    assert_eq!(
        turn_attachments(&history).ok(),
        Some(vec![
            json!({ "filename": "notes.md", "mimeType": "text/markdown", "dataBase64": encoded(b"# notes") })
        ])
    );
}

#[test]
fn a_path_in_the_file_name_is_reduced_to_its_last_segment() {
    let history = vec![user(json!([
        image(r"C:\Users\me\shot.png"),
        image("../up/../x.png"),
        image("")
    ]))];
    let names: Vec<String> = turn_attachments(&history)
        .unwrap_or_default()
        .iter()
        .map(|attachment| {
            attachment["filename"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        })
        .collect();
    assert_eq!(names, vec!["shot.png", "x.png", "attachment-3.png"]);
}

#[test]
fn more_files_than_the_gateway_takes_are_refused_before_sending() {
    let parts: Vec<Value> = (0..=MAX_ATTACHMENT_COUNT)
        .map(|n| image(&format!("{n}.png")))
        .collect();
    assert_eq!(
        refused(&[user(Value::Array(parts))]),
        Some(TOO_LARGE_MESSAGE)
    );
}

#[test]
fn a_file_over_the_gateway_per_file_limit_is_refused_before_sending() {
    let large = [PNG, &vec![0u8; MAX_ATTACHMENT_BYTES]].concat();
    let history = vec![user(json!([{
        "type": "file",
        "mime": "image/png",
        "filename": "large.png",
        "url": format!("data:image/png;base64,{}", encoded(&large)),
    }]))];
    assert_eq!(refused(&history), Some(TOO_LARGE_MESSAGE));
}

#[test]
fn files_over_the_gateway_total_limit_are_refused_before_sending() {
    let each = [PNG, &vec![0u8; MAX_ATTACHMENT_BYTES - PNG.len()]].concat();
    let part = json!({
        "type": "file",
        "mime": "image/png",
        "filename": "each.png",
        "url": format!("data:image/png;base64,{}", encoded(&each)),
    });
    let history = vec![user(json!([
        part.clone(),
        part.clone(),
        part.clone(),
        part
    ]))];
    assert_eq!(refused(&history), Some(TOO_LARGE_MESSAGE));
}

#[test]
fn a_type_the_gateway_cannot_carry_is_refused_before_sending() {
    let history = vec![user(json!([{
        "type": "file",
        "mime": "application/zip",
        "filename": "bundle.zip",
        "url": format!("data:application/zip;base64,{}", encoded(b"PK")),
    }]))];
    assert_eq!(refused(&history), Some(TYPE_MESSAGE));
}

#[test]
fn an_unreadable_inline_file_is_refused_rather_than_dropped() {
    for url in [
        "data:image/png,not-base64",
        "data:image/png;base64,%%%",
        "data:",
    ] {
        let history = vec![user(
            json!([{ "type": "file", "mime": "image/png", "filename": "a.png", "url": url }]),
        )];
        assert_eq!(refused(&history), Some(UNREADABLE_MESSAGE), "{url}");
    }
}

#[test]
fn an_ignored_part_never_counts() {
    let mut ignored = image("hidden.png");
    if let Value::Object(map) = &mut ignored {
        map.insert("ignored".into(), json!(true));
    }
    assert_eq!(
        turn_attachments(&[user(json!([ignored]))]).ok(),
        Some(Vec::new())
    );
}

#[test]
fn the_engine_api_takes_a_turn_carrying_everything_the_gateway_accepts() {
    let encoded_total = MAX_TOTAL_ATTACHMENT_BYTES.div_ceil(3) * 4;
    for operation in ["startTurn", "runSlashCommand"] {
        let limit = crate::route_catalog::ROUTES
            .iter()
            .find(|spec| spec.operation_id == operation)
            .and_then(|spec| spec.body_limit);
        assert!(
            limit.is_some_and(|limit| limit > encoded_total + MAX_INLINE_TEXT_BYTES),
            "{operation}"
        );
    }
}
