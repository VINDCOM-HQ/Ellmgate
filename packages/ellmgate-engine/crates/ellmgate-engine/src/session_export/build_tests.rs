use ellmgate_engine_api::Timestamp;
use serde_json::{Value, json};

use super::build::{BuildError, BuildInput, Built, build};
use super::bundle::{self, MAX_TOOL_OUTPUT_BYTES, Part, Surface};
use super::policy::{Policy, ToolOutputMode};
use super::sanitise::PathContext;

const SECRET: &str = "AKIA1234567890ABCDEF";
const ROOT: &str = "/home/alice/work/repo";
const HOME: &str = "/home/alice";

fn policy() -> Policy {
    Policy {
        enabled: true,
        ..Policy::disabled()
    }
}

fn session() -> Value {
    json!({
        "id": "ses_1",
        "title": format!("Fix {ROOT}/src/auth.ts\r\nnow"),
        "directory": ROOT,
        "time": { "created": 1_000, "updated": 61_000 }
    })
}

fn messages() -> Vec<Value> {
    vec![
        json!({
            "info": { "id": "msg_1", "role": "user", "time": { "created": 1_000 } },
            "parts": [
                { "type": "text", "text": format!("Look at {ROOT}/src/auth.ts and {HOME}/.ssh/config with key {SECRET}") },
                { "type": "text", "text": "hidden", "synthetic": true },
                { "type": "file", "mime": "image/png", "filename": format!("{HOME}/Desktop/shot.png"), "url": "data:image/png;base64,AAAA" }
            ]
        }),
        json!({
            "info": { "id": "msg_2", "role": "assistant", "providerId": "anthropic", "modelId": "claude-sonnet-4-6", "time": { "created": 2_000 } },
            "parts": [
                { "type": "step-start" },
                { "type": "reasoning", "text": "private chain of thought" },
                {
                    "type": "tool", "callId": "call_1", "tool": "edit",
                    "state": {
                        "status": "completed",
                        "input": { "filePath": format!("{ROOT}/src/auth.ts") },
                        "output": "x".repeat(MAX_TOOL_OUTPUT_BYTES + 100),
                        "metadata": { "kind": "edit", "diffStats": { "additions": 1, "deletions": 1 }, "filePath": format!("{ROOT}/src/auth.ts"), "diff": format!("--- {ROOT}/src/auth.ts\n+++ {ROOT}/src/auth.ts\n-a\n+b\n") }
                    }
                },
                {
                    "type": "tool", "callId": "call_2", "tool": "edit",
                    "state": {
                        "status": "completed", "input": {}, "output": "ok",
                        "metadata": { "kind": "edit", "diffStats": { "additions": 0, "deletions": 0 }, "filePath": "/etc/hosts", "diff": "--- /etc/hosts\n+++ /etc/hosts\n" }
                    }
                },
                { "type": "tool", "callId": "call_3", "tool": "bad tool!", "state": { "status": "error", "input": {}, "error": "boom" } },
                { "type": "text", "text": "Done." }
            ]
        }),
        json!({ "info": { "id": "msg_3", "role": "system" }, "parts": [{ "type": "text", "text": "ignored" }] }),
        json!({ "info": { "id": "msg_4", "role": "user" }, "parts": [{ "type": "step-start" }] }),
    ]
}

fn run(policy: &Policy) -> Result<Built, BuildError> {
    let session = session();
    let messages = messages();
    let paths = PathContext::new(&[ROOT], Some(HOME));
    build(BuildInput {
        session: &session,
        messages: &messages,
        policy,
        surface: Surface::Tui,
        tag: Some(String::from("auth-fix")),
        engine_version: "0.9.0 (local build)",
        now_ms: 99_000,
        paths: &paths,
    })
}

fn all_parts(built: &Built) -> Vec<&Part> {
    built
        .bundle
        .messages
        .iter()
        .flat_map(|message| message.parts.iter())
        .collect()
}

fn texts(built: &Built) -> String {
    serde_json::to_string(&built.bundle).expect("serialises")
}

#[test]
fn the_built_bundle_is_valid_and_canonical() {
    let built = run(&policy()).expect("builds");
    assert!(bundle::validate(&built.bundle).is_ok());
    let reparsed = bundle::parse(built.canonical.text.as_bytes()).expect("reparses");
    assert_eq!(reparsed, built.bundle);
    assert_eq!(built.bundle.producer.engine_version, "0.9.0localbuild");
    assert_eq!(built.bundle.exported_at, Timestamp::from_millis(99_000));
    assert!(
        built
            .canonical
            .text
            .contains(r#""exportedAt":"1970-01-01T00:01:39.000Z""#)
    );
    assert_eq!(built.bundle.stats.duration_ms, 60_000);
    assert_eq!(built.bundle.messages.len(), 2);
    assert_eq!(
        built.bundle.messages[1].model.as_deref(),
        Some("anthropic/claude-sonnet-4-6")
    );
    assert_eq!(
        built.bundle.session.models,
        vec!["anthropic/claude-sonnet-4-6"]
    );
}

#[test]
fn paths_become_project_relative_and_home_becomes_tilde() {
    let built = run(&policy()).expect("builds");
    let serialised = texts(&built);
    assert!(!serialised.contains(ROOT), "absolute project path leaked");
    assert!(!serialised.contains(HOME), "home directory leaked");
    assert!(serialised.contains("~/.ssh/config"));
    assert!(serialised.contains("src/auth.ts"));
    assert_eq!(built.bundle.session.title, "Fix src/auth.ts now");
    let diffs: Vec<&str> = all_parts(&built)
        .into_iter()
        .filter_map(|part| match part {
            Part::Diff { path, .. } => Some(path.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        diffs,
        vec!["src/auth.ts"],
        "diffs outside the workspace are dropped"
    );
}

#[test]
fn secrets_are_redacted_and_counted() {
    let built = run(&policy()).expect("builds");
    assert!(!texts(&built).contains(SECRET));
    assert!(built.redaction_total >= 1);
    assert_eq!(
        built.bundle.redaction.counts.get("aws_access_key"),
        Some(&1)
    );
    assert_eq!(built.bundle.redaction.scanner, "ellmgate-secrets");
}

#[test]
fn reasoning_is_dropped_unless_policy_allows_it() {
    let has_reasoning = |built: &Built| {
        all_parts(built)
            .iter()
            .any(|part| matches!(part, Part::Reasoning { .. }))
    };
    assert!(!has_reasoning(&run(&policy()).expect("builds")));
    let allowed = Policy {
        include_reasoning: true,
        ..policy()
    };
    assert!(has_reasoning(&run(&allowed).expect("builds")));
}

#[test]
fn tool_output_is_truncated_or_dropped_per_policy() {
    let built = run(&policy()).expect("builds");
    let first_tool = all_parts(&built).into_iter().find_map(|part| match part {
        Part::Tool {
            output,
            output_truncated,
            ..
        } => Some((output.clone(), *output_truncated)),
        _ => None,
    });
    let (output, truncated) = first_tool.expect("tool part");
    assert!(truncated);
    assert!(output.len() <= MAX_TOOL_OUTPUT_BYTES);
    assert_eq!(built.truncated_tool_outputs, 1);

    let none = Policy {
        tool_output: ToolOutputMode::None,
        ..policy()
    };
    let dropped = run(&none).expect("builds");
    assert!(all_parts(&dropped).iter().all(|part| match part {
        Part::Tool { output, .. } => output.is_empty(),
        _ => true,
    }));
}

#[test]
fn synthetic_text_is_skipped_attachments_are_omitted_and_tool_names_sanitised() {
    let built = run(&policy()).expect("builds");
    let serialised = texts(&built);
    assert!(!serialised.contains("hidden"));
    assert!(!serialised.contains("data:image/png"));
    assert_eq!(built.omitted_attachments, 1);
    assert!(all_parts(&built).iter().any(|part| matches!(
        part,
        Part::AttachmentOmitted { filename: Some(name), .. } if name == "shot.png"
    )));
    assert!(all_parts(&built).iter().any(|part| matches!(
        part,
        Part::Tool { name, .. } if name == "bad_tool_"
    )));
}

#[test]
fn an_invalid_tag_and_an_oversized_bundle_are_rejected() {
    let session = session();
    let messages = messages();
    let paths = PathContext::new(&[ROOT], Some(HOME));
    let policy = policy();
    let invalid = build(BuildInput {
        session: &session,
        messages: &messages,
        policy: &policy,
        surface: Surface::Desktop,
        tag: Some(String::from("Bad Tag")),
        engine_version: "1",
        now_ms: 1,
        paths: &paths,
    });
    assert!(matches!(invalid, Err(BuildError::InvalidTag)));

    let small = Policy {
        max_bundle_bytes: 64 * 1024,
        ..policy
    };
    let huge: Vec<Value> = (0..40)
        .map(|index| {
            json!({
                "info": { "id": format!("m{index}"), "role": "user", "time": { "created": 1 } },
                "parts": [{ "type": "text", "text": "y".repeat(4096) }]
            })
        })
        .collect();
    let too_large = build(BuildInput {
        session: &session,
        messages: &huge,
        policy: &small,
        surface: Surface::Vscode,
        tag: None,
        engine_version: "1",
        now_ms: 1,
        paths: &paths,
    });
    assert!(matches!(
        too_large,
        Err(BuildError::OverCap { limit, .. }) if limit == 64 * 1024
    ));
}

fn exchange_data(name: &str) -> Value {
    let path = format!(
        "{}/../../../sdk/contract/v1/exchanges/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).expect("exchange fixture");
    let exchange: Value = serde_json::from_str(&text).expect("exchange json");
    exchange["response"]["body"]["data"].clone()
}

fn key_set(value: &Value) -> Vec<String> {
    value
        .as_object()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default()
}

#[test]
fn the_preview_reply_carries_an_rfc3339_expiry_and_the_contract_fields() {
    let built = run(&policy()).expect("built");
    let draft = super::wire::preview_without_id(super::wire::PreviewParts {
        expires_at_ms: 1_731_550_300_000,
        built: &built,
        policy: &policy(),
    });
    let reply = ellmgate_engine_api::session_export::SessionExportPreview {
        preview_id: String::from("0123456789abcdef0123456789abcdef"),
        ..draft
    };
    let wire = serde_json::to_value(&reply).expect("serialise");
    assert_eq!(wire["expiresAt"], json!("2024-11-14T02:11:40.000Z"));
    assert_eq!(
        Timestamp::from_millis(1_731_550_300_000).to_string(),
        "2024-11-14T02:11:40.000Z"
    );
    let mut expected = key_set(&exchange_data("previewSessionExport.desktop"));
    let mut actual = key_set(&wire);
    expected.sort();
    actual.sort();
    assert_eq!(actual, expected);
    let parsed: ellmgate_engine_api::session_export::SessionExportPreview =
        serde_json::from_value(exchange_data("previewSessionExport.desktop"))
            .expect("exchange parses");
    assert_eq!(parsed.expires_at.to_string(), "2024-11-14T02:11:40.000Z");
}

#[test]
fn the_policy_reply_matches_the_recorded_exchange() {
    let policy = Policy {
        enabled: true,
        allowed_purposes: vec![
            super::policy::Purpose::Colleague,
            super::policy::Purpose::Support,
        ],
        tool_output: ToolOutputMode::Truncated,
        ..Policy::disabled()
    };
    let status = super::wire::policy_status(&policy, true);
    let wire = serde_json::to_value(&status).expect("serialise");
    let recorded = exchange_data("getSessionExportPolicy.enabled");
    let mut expected = key_set(&recorded["policy"]);
    let mut actual = key_set(&wire["policy"]);
    expected.sort();
    actual.sort();
    assert_eq!(actual, expected);
    assert_eq!(wire["available"], json!(true));
    assert_eq!(
        wire["policy"]["allowedPurposes"],
        json!(["colleague", "support"])
    );
}
