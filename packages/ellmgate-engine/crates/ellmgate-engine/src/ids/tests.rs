use axum::http::{HeaderValue, StatusCode, header};
use serde_json::json;

use super::*;

const SESSION: &str = "sn_01jcz00000000000000000test";
const MESSAGE: &str = "mg_01jcz00000000000000000test";
const PART: &str = "bk_01jcz00000000000000000test";
const CHECKPOINT: &str = "cp_01jcz00000000000000000test";
const PTY: &str = "tm_01jcz00000000000000000test";
const LEGACY_SESSION: &str = "ses_0123456789abABCDEFGHIJ0123";
const SHA1_PROJECT: &str = "0123456789abcdef0123456789abcdef01234567";
const SHA256_PROJECT: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn hostile_values() -> Vec<String> {
    let mut values: Vec<String> = [
        "",
        ".",
        "..",
        "../..",
        "..\\..",
        "/",
        "\\",
        "a/b",
        "a\\b",
        "ses_0123456789ab/../../../etc",
        "sn_01jcz0000000000000000/../",
        "sn_01jcz00000000000000000tes\\",
        "sn_01jcz00000000000000000te\u{0}t",
        "sn_01jcz00000000000000000tes\u{0430}",
        "ses_0123456789abABCDEFGHIJ012\\",
        "ses_0123456789abABCDEFGHIJ012.",
        "ses_0123456789abABCDEFGHIJ012 ",
        "ses_0123456789abABCDEFGHIJ01\u{0}3",
        "ses_0123456789abABCDEFGHIJ01\n3",
        "ses_0123456789abABCDEFGHIJ01\r3",
        "ses_0123456789abABCDEFGHIJ01\u{7f}3",
        "\u{1b}[31m",
        "CON",
        "con",
        "PRN",
        "AUX",
        "NUL",
        "nul.txt",
        "COM1",
        "LPT9",
        "C:",
        "C:\\Windows",
        "\\\\?\\C:\\",
        "\u{0455}es_0123456789abABCDEFGHIJ0123",
        "ses\u{ff3f}0123456789abABCDEFGHIJ0123",
        "ses_\u{ff10}123456789abABCDEFGHIJ0123",
        "ses_0123456789abABCDEFGHIJ012\u{0430}",
        "\u{2024}\u{2024}",
        "\u{ff0e}\u{ff0e}",
        "\u{2215}etc",
        "ses_0123456789abABCDEFGHIJ0123\u{200b}",
        "%2e%2e",
        "mem_0123456789abcdef/..",
    ]
    .iter()
    .map(|value| value.to_string())
    .collect();
    values.push(format!("ses_{}", "a".repeat(5000)));
    values.push("a".repeat(70_000));
    values
}

fn every_kind() -> [IdKind; 8] {
    [
        IdKind::Session,
        IdKind::Message,
        IdKind::Part,
        IdKind::Checkpoint,
        IdKind::Pty,
        IdKind::Project,
        IdKind::Worktree,
        IdKind::MemoryFact,
    ]
}

#[test]
fn every_kind_rejects_traversal_separators_devices_controls_lookalikes_and_overlong_values() {
    for kind in every_kind() {
        for value in hostile_values() {
            assert!(!kind.accepts(&value), "{kind:?} accepted {value:?}");
        }
    }
}

#[test]
fn engine_ids_accept_exactly_what_the_identifier_generator_produces() {
    for (kind, eid_kind) in [
        (IdKind::Session, EidKind::Session),
        (IdKind::Message, EidKind::Message),
        (IdKind::Part, EidKind::Block),
        (IdKind::Checkpoint, EidKind::Checkpoint),
        (IdKind::Pty, EidKind::Terminal),
    ] {
        for _ in 0..64 {
            let minted = crate::id_mint::mint_string(eid_kind);
            assert!(kind.accepts(&minted), "{kind:?} {minted}");
        }
    }
    assert!(IdKind::Session.accepts(SESSION));
    assert!(IdKind::Message.accepts(MESSAGE));
    assert!(IdKind::Part.accepts(PART));
    assert!(IdKind::Checkpoint.accepts(CHECKPOINT));
    assert!(IdKind::Pty.accepts(PTY));
}

#[test]
fn engine_ids_are_bound_to_their_own_prefix() {
    assert!(!IdKind::Session.accepts(MESSAGE));
    assert!(!IdKind::Message.accepts(SESSION));
    assert!(!IdKind::Part.accepts(MESSAGE));
    assert!(!IdKind::Checkpoint.accepts(SESSION));
    assert!(!IdKind::Pty.accepts(SESSION));
}

#[test]
fn the_old_id_shape_is_rejected() {
    for value in [
        LEGACY_SESSION,
        "msg_0123456789abABCDEFGHIJ0123",
        "prt_0123456789abABCDEFGHIJ0123",
        "chk_0123456789abABCDEFGHIJ0123",
        "pty_0123456789abABCDEFGHIJ0123",
    ] {
        for kind in every_kind() {
            assert!(!kind.accepts(value), "{kind:?} accepted {value}");
        }
    }
}

#[test]
fn engine_ids_reject_wrong_length_case_and_alphabet() {
    for value in [
        "sn_",
        "sn_1",
        "sn_01jcz00000000000000000tes",
        "sn_01jcz00000000000000000tests",
        "SN_01jcz00000000000000000test",
        "sn-01jcz00000000000000000test",
        "sn_01JCZ00000000000000000test",
        "sn_01jcz00000000000000000tesi",
        "sn_01jcz00000000000000000tesl",
        "sn_01jcz00000000000000000teso",
        "sn_01jcz00000000000000000tesu",
        "sn__1jcz00000000000000000test",
    ] {
        assert!(!IdKind::Session.accepts(value), "{value}");
    }
}

#[test]
fn client_proposed_ids_must_be_within_ten_minutes_of_engine_time() {
    let now = crate::clock::now_ms();
    let fresh = crate::id_mint::mint_string(EidKind::Message);
    assert!(within_clock_skew(&fresh, now));
    assert!(within_clock_skew(&fresh, now + 9 * 60 * 1000));
    assert!(!within_clock_skew(&fresh, now + 11 * 60 * 1000));
    assert!(!within_clock_skew(
        &fresh,
        now.saturating_sub(11 * 60 * 1000)
    ));
    let body = json!({
        "messageId": fresh,
        "parts": [{ "id": crate::id_mint::mint_string(EidKind::Block) }]
    });
    assert!(message_input_at(&body, now).is_ok());
    let stale = message_input_at(&body, now + 11 * 60 * 1000).expect_err("rejected");
    assert_eq!(stale.field(), "messageId");
    let skewed_part = json!({ "parts": [{ "id": PART }] });
    assert_eq!(
        message_input_at(&skewed_part, now)
            .expect_err("rejected")
            .field(),
        "parts.id"
    );
    assert_eq!(proposed_ids(&body).len(), 2);
}

#[test]
fn project_ids_are_global_or_a_lowercase_git_object_name() {
    assert!(IdKind::Project.accepts("global"));
    assert!(IdKind::Project.accepts(SHA1_PROJECT));
    assert!(IdKind::Project.accepts(SHA256_PROJECT));
    for value in [
        "GLOBAL",
        "global ",
        "0123456789ABCDEF0123456789abcdef01234567",
        "0123456789abcdef0123456789abcdef0123456",
        "0123456789abcdef0123456789abcdef012345678",
        "0123456789abcdef0123456789abcdef0123456g",
        "project",
        SESSION,
    ] {
        assert!(!IdKind::Project.accepts(value), "{value}");
    }
}

#[test]
fn worktree_ids_are_bounded_lowercase_slugs_that_are_not_device_names() {
    for value in ["brave-otter", "feature-1", "a", "v2", &"a".repeat(64)] {
        assert!(IdKind::Worktree.accepts(value), "{value}");
    }
    for value in [
        "-lead",
        "trail-",
        "double--dash",
        "Upper",
        "under_score",
        "dot.ted",
        "con",
        "prn",
        "aux",
        "nul",
        "com1",
        "lpt3",
        &"a".repeat(65),
    ] {
        assert!(!IdKind::Worktree.accepts(value), "{value}");
    }
}

#[test]
fn memory_fact_ids_keep_the_format_remember_generates() {
    assert!(IdKind::MemoryFact.accepts("mem_0123456789abcdef"));
    assert!(is_fact_id("mem_0123456789abcdef"));
    assert!(!IdKind::MemoryFact.accepts("mem_0123456789ABCDEF"));
    assert!(!IdKind::MemoryFact.accepts("mem_0123456789abcdef0"));
}

#[test]
fn optional_fields_accept_absent_null_and_valid_values_only() {
    assert!(optional_field(&json!({}), "messageId", IdKind::Message).is_ok());
    assert!(optional_field(&json!({ "messageId": null }), "messageId", IdKind::Message).is_ok());
    assert!(
        optional_field(
            &json!({ "messageId": MESSAGE }),
            "messageId",
            IdKind::Message
        )
        .is_ok()
    );
    for bad in [
        json!({ "messageId": "" }),
        json!({ "messageId": "../x" }),
        json!({ "messageId": 7 }),
        json!({ "messageId": ["msg"] }),
        json!({ "messageId": SESSION }),
    ] {
        let error = optional_field(&bad, "messageId", IdKind::Message).expect_err("rejected");
        assert_eq!(error.field(), "messageId");
    }
}

#[test]
fn message_input_checks_the_message_id_and_every_part_id() {
    assert!(message_input(&json!({})).is_ok());
    let message = crate::id_mint::mint_string(EidKind::Message);
    let part = crate::id_mint::mint_string(EidKind::Block);
    assert!(
        message_input(&json!({
            "messageId": message,
            "invocationPartID": PART,
            "parts": [{ "id": part, "type": "text" }, { "type": "text" }]
        }))
        .is_ok()
    );
    for (body, field) in [
        (json!({ "messageId": "..\\..\\x" }), "messageId"),
        (json!({ "invocationPartID": "CON" }), "invocationPartID"),
        (
            json!({ "parts": [{ "id": part }, { "id": "a/b" }] }),
            "parts.id",
        ),
        (json!({ "parts": [{ "id": 1 }] }), "parts.id"),
    ] {
        let error = message_input(&body).expect_err("rejected");
        assert_eq!(error.field(), field);
    }
}

#[tokio::test]
async fn the_rejection_is_a_generic_400_with_a_stable_code_that_never_echoes_input() {
    let hostile = "..\\..\\secret-<script>";
    let error = require(hostile, IdKind::Session, "sessionId").expect_err("rejected");
    assert_eq!(error.to_string(), "sessionId is not a valid identifier");
    let response = error.into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL),
        Some(&HeaderValue::from_static("no-store"))
    );
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .expect("body");
    let text = String::from_utf8(body.to_vec()).expect("utf8");
    assert!(!text.contains("secret"), "{text}");
    let value: serde_json::Value = serde_json::from_str(&text).expect("json");
    assert_eq!(value["error"]["code"], INVALID_ID_CODE);
    assert_eq!(value["error"]["status"], 400);
    assert_eq!(value["error"]["details"]["field"], "sessionId");
}
