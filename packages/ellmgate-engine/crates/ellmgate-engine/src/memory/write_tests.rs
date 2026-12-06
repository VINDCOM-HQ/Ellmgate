use serde_json::{Value, json};

use super::super::{list_facts, recall};
use super::*;

const AWS_KEY: &str = "AKIA1234567890ABCDEF";

fn temp_storage(name: &str) -> Storage {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-engine-memory-write-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    Storage::at(root)
}

fn enabled() -> Value {
    json!({ "memoryPolicy": { "enabled": true } })
}

fn fact<'a>(hall: &'a str, text: &'a str) -> NewFact<'a> {
    NewFact {
        hall,
        text,
        source_session: Some("ses_1"),
        source_message: Some("msg_1"),
    }
}

#[test]
fn an_allowed_write_is_stored_with_a_normalised_hall_and_provenance() {
    let storage = temp_storage("allowed");
    let stored = remember(
        &storage,
        &enabled(),
        "ws1",
        &fact("Tech Stack", "  uses bun  "),
    )
    .expect("allowed write");
    assert_eq!(stored["hall"], json!("tech_stack"));
    assert_eq!(stored["text"], json!("uses bun"));
    assert_eq!(stored["sourceSessionId"], json!("ses_1"));
    assert_eq!(stored["sourceMessageId"], json!("msg_1"));
    assert!(stored.get("ttlAt").is_none());
    assert_eq!(list_facts(&storage, "ws1", None).len(), 1);
}

#[test]
fn a_disabled_memory_refuses_every_write() {
    let storage = temp_storage("disabled");
    for config in [
        json!({}),
        json!({ "memoryPolicy": { "enabled": false }, "experimental": { "memory": true } }),
    ] {
        assert_eq!(
            remember(&storage, &config, "ws1", &fact("team", "fact")),
            Err(WriteRejection::Disabled)
        );
    }
    assert!(list_facts(&storage, "ws1", None).is_empty());
}

#[test]
fn the_local_experimental_flag_enables_writes_without_a_managed_policy() {
    let storage = temp_storage("experimental");
    let config = json!({ "experimental": { "memory": true } });
    assert!(
        remember(
            &storage,
            &config,
            "ws1",
            &fact("team", "sarah owns billing")
        )
        .is_ok()
    );
}

#[test]
fn a_malformed_policy_fails_closed() {
    let storage = temp_storage("malformed");
    for policy in [
        json!({ "enabled": true, "retentionDays": -1 }),
        json!({ "enabled": true, "retentionDays": "30" }),
        json!({ "enabled": true, "maxFactsPerWorkspace": 1.5 }),
        json!({ "enabled": true, "disallowedHalls": "secret" }),
        json!({ "enabled": true, "disallowedHalls": [1] }),
    ] {
        let config = json!({ "memoryPolicy": policy });
        assert_eq!(
            remember(&storage, &config, "ws1", &fact("team", "fact")),
            Err(WriteRejection::PolicyInvalid)
        );
    }
    let non_object = json!({ "memoryPolicy": true, "experimental": { "memory": true } });
    assert_eq!(
        remember(&storage, &non_object, "ws1", &fact("team", "fact")),
        Err(WriteRejection::PolicyInvalid)
    );
    assert!(list_facts(&storage, "ws1", None).is_empty());
}

#[test]
fn a_disallowed_hall_is_refused_after_normalisation() {
    let storage = temp_storage("disallowed");
    let config =
        json!({ "memoryPolicy": { "enabled": true, "disallowedHalls": ["Personal Data"] } });
    assert_eq!(
        remember(&storage, &config, "ws1", &fact("personal data", "fact")),
        Err(WriteRejection::HallDisallowed(String::from(
            "personal_data"
        )))
    );
    assert!(remember(&storage, &config, "ws1", &fact("team", "fact")).is_ok());
}

#[test]
fn the_per_workspace_cap_is_enforced_and_scoped_to_the_workspace() {
    let storage = temp_storage("cap");
    let config = json!({ "memoryPolicy": { "enabled": true, "maxFactsPerWorkspace": 2 } });
    assert!(remember(&storage, &config, "ws1", &fact("team", "one")).is_ok());
    assert!(remember(&storage, &config, "ws1", &fact("team", "two")).is_ok());
    assert_eq!(
        remember(&storage, &config, "ws1", &fact("team", "three")),
        Err(WriteRejection::CapReached(2))
    );
    assert!(remember(&storage, &config, "ws2", &fact("team", "other workspace")).is_ok());
}

#[test]
fn expired_facts_do_not_count_towards_the_cap() {
    let storage = temp_storage("cap-expired");
    let config = json!({ "memoryPolicy": { "enabled": true, "maxFactsPerWorkspace": 1 } });
    let expired = json!({
        "id": "mem_expired",
        "workspace": "ws1",
        "hall": "team",
        "text": "stale",
        "createdAt": 1,
        "updatedAt": 1,
        "ttlAt": 2,
    });
    crate::store::test_support::repo(&storage)
        .put_memory_fact("ws1", &expired)
        .expect("seed expired fact");
    assert!(remember(&storage, &config, "ws1", &fact("team", "fresh")).is_ok());
}

#[test]
fn retention_sets_a_ttl_and_expired_facts_are_not_recalled() {
    let storage = temp_storage("retention");
    let config = json!({ "memoryPolicy": { "enabled": true, "retentionDays": 30 } });
    let before = crate::clock::now_ms();
    let stored = remember(
        &storage,
        &config,
        "ws1",
        &fact("decisions", "chose drizzle orm"),
    )
    .expect("write");
    let ttl = stored["ttlAt"].as_u64().expect("ttl");
    assert!(ttl >= before + 30 * 86_400_000);

    let expired = json!({
        "id": "mem_old",
        "workspace": "ws1",
        "hall": "decisions",
        "text": "chose prisma orm",
        "createdAt": 1,
        "updatedAt": 1,
        "ttlAt": 2,
    });
    crate::store::test_support::repo(&storage)
        .put_memory_fact("ws1", &expired)
        .expect("seed expired fact");
    let results = recall(&storage, "ws1", "orm", None, Some(10), &[]);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].0["id"], stored["id"]);
    assert!(
        crate::store::test_support::repo(&storage)
            .memory_facts("ws1")
            .unwrap_or_default()
            .iter()
            .all(|fact| fact["id"] != "mem_old")
    );
}

#[test]
fn an_enormous_retention_saturates_instead_of_overflowing() {
    let policy = MemoryPolicy::from_config(&json!({
        "memoryPolicy": { "enabled": true, "retentionDays": u64::MAX }
    }))
    .expect("policy");
    assert_eq!(policy.ttl_from(1_000), Some(u64::MAX));
}

#[test]
fn oversized_and_empty_inputs_are_rejected() {
    let storage = temp_storage("oversized");
    let long_text = "a".repeat(MAX_TEXT_CHARS + 1);
    let long_hall = "h".repeat(MAX_HALL_CHARS + 1);
    assert_eq!(
        remember(&storage, &enabled(), "ws1", &fact("team", &long_text)),
        Err(WriteRejection::TextTooLong)
    );
    assert_eq!(
        remember(&storage, &enabled(), "ws1", &fact(&long_hall, "fact")),
        Err(WriteRejection::HallTooLong)
    );
    assert_eq!(
        remember(&storage, &enabled(), "ws1", &fact("team", "   ")),
        Err(WriteRejection::EmptyText)
    );
    let at_limit = "a".repeat(MAX_TEXT_CHARS);
    assert!(remember(&storage, &enabled(), "ws1", &fact("team", &at_limit)).is_ok());
}

#[test]
fn control_characters_are_rejected_but_newlines_are_kept() {
    let storage = temp_storage("control");
    for text in ["null\0byte", "carriage\rreturn", "escape\u{1b}[31m"] {
        assert_eq!(
            remember(&storage, &enabled(), "ws1", &fact("team", text)),
            Err(WriteRejection::ControlCharacters)
        );
    }
    assert_eq!(
        remember(&storage, &enabled(), "ws1", &fact("te\0am", "fact")),
        Err(WriteRejection::ControlCharacters)
    );
    assert!(
        remember(
            &storage,
            &enabled(),
            "ws1",
            &fact("team", "line one\nline\ttwo")
        )
        .is_ok()
    );
}

#[test]
fn a_secret_is_never_stored_and_the_rejection_never_echoes_it() {
    let storage = temp_storage("secret");
    let text = format!("the staging aws key is {AWS_KEY}");
    let rejection =
        remember(&storage, &enabled(), "ws1", &fact("team", &text)).expect_err("secret refused");
    assert!(matches!(rejection, WriteRejection::SecretDetected(_)));
    assert!(!rejection.to_string().contains(AWS_KEY));
    assert!(list_facts(&storage, "ws1", None).is_empty());
}

#[test]
fn the_credential_floor_refuses_a_secret_whatever_the_dlp_policy_says() {
    let storage = temp_storage("secret-allowed");
    let config = json!({
        "memoryPolicy": { "enabled": true },
        "security": {
            "enabled": false,
            "secretScanning": { "enabled": false, "action": "" },
            "allowlist": [AWS_KEY]
        }
    });
    let text = format!("key {AWS_KEY}");
    assert!(matches!(
        remember(&storage, &config, "ws1", &fact("team", &text)),
        Err(WriteRejection::SecretDetected(_))
    ));
    assert!(list_facts(&storage, "ws1", None).is_empty());
}

#[test]
fn a_credential_in_the_hall_is_refused_by_the_floor() {
    let storage = temp_storage("secret-hall");
    assert!(matches!(
        remember(&storage, &enabled(), "ws1", &fact(AWS_KEY, "a note")),
        Err(WriteRejection::SecretDetected(_))
    ));
}

#[test]
fn community_memory_applies_the_floor_and_no_enterprise_dlp_policy() {
    let storage = temp_storage("custom-pattern");
    let config = json!({
        "memoryPolicy": { "enabled": true },
        "security": {
            "secretScanning": { "enabled": true, "action": "block" },
            "customPatterns": [{ "name": "project codename", "regex": "falcon-[0-9]+", "action": "block" }]
        }
    });
    assert!(
        remember(
            &storage,
            &config,
            "ws1",
            &fact("team", "falcon-42 ships next week")
        )
        .is_ok()
    );
    assert!(
        remember(
            &storage,
            &config,
            "ws1",
            &fact("team", "the model id is hf_abcdefghijklmnopqrstuvwxyz0123")
        )
        .is_ok()
    );
}

#[test]
fn rejection_reasons_are_stable_codes_without_content() {
    assert_eq!(WriteRejection::Disabled.code(), "disabled");
    assert_eq!(WriteRejection::CapReached(3).code(), "cap_reached");
    assert_eq!(
        WriteRejection::SecretDetected(String::from("x")).code(),
        "secret_detected"
    );
    assert_eq!(
        WriteRejection::HallDisallowed(String::from("x")).code(),
        "hall_disallowed"
    );
}

#[test]
fn normalize_hall_maps_to_a_safe_identifier() {
    assert_eq!(normalize_hall("  Tech-Stack "), "tech_stack");
    assert_eq!(normalize_hall(""), "general");
    assert_eq!(normalize_hall("../etc"), "___etc");
}
