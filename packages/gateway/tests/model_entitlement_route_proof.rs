mod entitlement_support;

use anyhow::Context as _;
use axum::http::StatusCode;
use ellmgate_gateway::admin::{AuditEvent, AuditOutcome, RequestLogRecord};
use ellmgate_gateway::db::Db;
use entitlement_support::*;
use serde_json::{Value, json};
use std::sync::atomic::Ordering;
use uuid::Uuid;

type WireBody = fn(&str) -> Value;

const NATIVE_TURN: &str = "/api/v1/sessions/0198c1b2-0000-7000-8000-00000000c0de/turns";

fn native_chat(model: &str) -> Value {
    json!({
        "model": model,
        "providerId": PROVIDER,
        "messages": [{ "role": "user", "content": PROMPT_CANARY }],
    })
}

fn openai_chat(model: &str, stream: bool) -> Value {
    json!({
        "model": model,
        "stream": stream,
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": PROMPT_CANARY },
                { "type": "image_url", "image_url": { "url": "http://127.0.0.1:9/never-fetched.png" } }
            ]
        }],
    })
}

fn responses(model: &str, stream: bool) -> Value {
    json!({ "model": model, "stream": stream, "input": PROMPT_CANARY })
}

fn embeddings(model: &str) -> Value {
    json!({ "model": model, "input": PROMPT_CANARY })
}

fn assert_openai_refusal(reply: &Reply, label: &str) {
    assert_eq!(
        reply.status,
        StatusCode::BAD_REQUEST,
        "{label}: {}",
        reply.text()
    );
    assert_eq!(reply.error_code(), Some("model_not_available"), "{label}");
    assert_eq!(
        reply.json(),
        Some(json!({
            "error": {
                "message": REFUSAL_MESSAGE,
                "type": "invalid_request_error",
                "param": "model",
                "code": "model_not_available",
            }
        })),
        "{label}"
    );
    assert_names_no_model(reply, label);
}

fn assert_native_refusal(reply: &Reply, label: &str) {
    assert_eq!(
        reply.status,
        StatusCode::BAD_REQUEST,
        "{label}: {}",
        reply.text()
    );
    assert_eq!(reply.error_code(), Some("model_not_available"), "{label}");
    assert_eq!(
        reply.json(),
        Some(json!({
            "error": {
                "code": "model_not_available",
                "message": REFUSAL_MESSAGE,
                "status": 400,
            }
        })),
        "{label}"
    );
    assert_names_no_model(reply, label);
}

fn assert_names_no_model(reply: &Reply, label: &str) {
    let text = reply.text();
    for name in [
        UNENTITLED_MODEL,
        NONEXISTENT_MODEL,
        ENTITLED_MODEL,
        PROVIDER,
    ] {
        assert!(!text.contains(name), "{label} reveals {name}: {text}");
    }
}

fn assert_refusal_row(row: &RequestLogRecord, surface: &str, model: &str) -> anyhow::Result<()> {
    assert_eq!(row.source_surface, surface);
    assert_eq!(row.outcome, "policy_denied");
    assert_eq!(row.error_class, "entitlement");
    assert_eq!(row.error_code.as_deref(), Some("model_not_available"));
    assert_eq!(row.model, model);
    assert!(row.latency_ms.is_some());
    assert_eq!(row.input_tokens, None);
    assert_eq!(row.output_tokens, None);
    let serialised = serde_json::to_string(row).context("row json")?;
    assert!(!serialised.contains(PROMPT_CANARY));
    Ok(())
}

fn assert_refusal_audit(audit: &AuditEvent, row: &RequestLogRecord) {
    assert!(matches!(audit.outcome, AuditOutcome::PolicyDenied));
    assert_eq!(audit.request_id, row.request_id);
    assert_eq!(audit.model_id, row.model);
    assert_eq!(audit.provider_id, row.provider);
}

async fn refuse_once(
    harness: &Harness,
    path: &str,
    body: Value,
    surface: &str,
    model: &str,
    native: bool,
) -> anyhow::Result<(RequestLogRecord, AuditEvent)> {
    harness.clear();
    refuse_without_clearing(harness, path, body, surface, model, native).await
}

async fn refuse_without_clearing(
    harness: &Harness,
    path: &str,
    body: Value,
    surface: &str,
    model: &str,
    native: bool,
) -> anyhow::Result<(RequestLogRecord, AuditEvent)> {
    let reply = harness.authed(path, body).await?;
    if native {
        assert_native_refusal(&reply, surface);
    } else {
        assert_openai_refusal(&reply, surface);
    }
    let (rows, audits) = harness.settled(1, 1).await;
    assert_eq!(rows.len(), 1, "{surface}: exactly one request-log row");
    assert_eq!(audits.len(), 1, "{surface}: exactly one audit event");
    assert_refusal_row(&rows[0], surface, model)?;
    assert_refusal_audit(&audits[0], &rows[0]);
    Ok((rows[0].clone(), audits[0].clone()))
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_REDIS_URL"]
async fn every_model_route_refuses_an_unentitled_model_before_any_other_work() {
    let harness = unreachable_database_harness()
        .await
        .expect("unreachable_database_harness");

    refuse_once(
        &harness,
        NATIVE_TURN,
        native_chat(UNENTITLED_MODEL),
        "gateway_native_chat",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_once");
    refuse_once(
        &harness,
        "/v1/chat/completions",
        openai_chat(UNENTITLED_MODEL, false),
        "gateway_chat",
        UNENTITLED_MODEL,
        false,
    )
    .await
    .expect("refuse_once");
    refuse_once(
        &harness,
        "/v1/chat/completions",
        openai_chat(UNENTITLED_MODEL, true),
        "gateway_chat_stream",
        UNENTITLED_MODEL,
        false,
    )
    .await
    .expect("refuse_once");
    refuse_once(
        &harness,
        "/v1/responses",
        responses(UNENTITLED_MODEL, false),
        "gateway_responses",
        UNENTITLED_MODEL,
        false,
    )
    .await
    .expect("refuse_once");
    refuse_once(
        &harness,
        "/v1/responses",
        responses(UNENTITLED_MODEL, true),
        "gateway_responses_stream",
        UNENTITLED_MODEL,
        false,
    )
    .await
    .expect("refuse_once");
    let (_, embeddings_audit) = refuse_once(
        &harness,
        "/v1/embeddings",
        embeddings(UNENTITLED_MODEL),
        "gateway_embeddings",
        UNENTITLED_MODEL,
        false,
    )
    .await
    .expect("refuse_once");
    assert!(embeddings_audit.session_id.is_none());

    let session_id = Uuid::new_v4();
    let (summary_row, summary_audit) = refuse_once(
        &harness,
        &format!("/api/v1/sessions/{session_id}/summaries"),
        json!({ "providerId": PROVIDER, "modelId": UNENTITLED_MODEL }),
        "gateway_session_summarize",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_once");
    assert_eq!(summary_row.provider, PROVIDER);
    assert_eq!(summary_audit.session_id, Some(session_id.to_string()));

    harness.assert_no_downstream_work();
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_REDIS_URL"]
async fn an_entitled_model_passes_the_refusal_and_reaches_the_next_stage() {
    let harness = unreachable_database_harness()
        .await
        .expect("unreachable_database_harness");
    let reply = harness
        .authed(NATIVE_TURN, native_chat(ENTITLED_MODEL))
        .await
        .expect("reply");
    assert_ne!(
        reply.error_code(),
        Some("model_not_available"),
        "{}",
        reply.text()
    );
    assert_ne!(
        reply.status,
        StatusCode::OK,
        "the unreachable database stops the turn"
    );
    assert!(
        harness
            .rows()
            .iter()
            .all(|row| row.error_code.as_deref() != Some("model_not_available"))
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_REDIS_URL"]
async fn an_unentitled_model_and_a_nonexistent_model_are_indistinguishable() {
    let harness = unreachable_database_harness()
        .await
        .expect("unreachable_database_harness");
    let cases: [(&str, WireBody); 5] = [
        (NATIVE_TURN, native_chat),
        ("/v1/chat/completions", |model| openai_chat(model, false)),
        ("/v1/chat/completions", |model| openai_chat(model, true)),
        ("/v1/responses", |model| responses(model, false)),
        ("/v1/embeddings", embeddings),
    ];
    for (path, body) in cases {
        let unentitled = harness
            .authed(path, body(UNENTITLED_MODEL))
            .await
            .expect("reply");
        let nonexistent = harness
            .authed(path, body(NONEXISTENT_MODEL))
            .await
            .expect("reply");
        assert_eq!(unentitled.status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(unentitled.status, nonexistent.status, "{path}");
        assert_eq!(
            unentitled.comparable_headers(),
            nonexistent.comparable_headers(),
            "{path}"
        );
        assert_eq!(unentitled.bytes, nonexistent.bytes, "{path}");
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_REDIS_URL"]
async fn an_unsafe_model_label_is_recorded_as_unknown_in_both_the_row_and_the_audit() {
    let harness = unreachable_database_harness()
        .await
        .expect("unreachable_database_harness");
    let spoofed = format!("=HYPERLINK(\"x\")\r\n{}", "m".repeat(300));
    let mut body = native_chat(&spoofed);
    body["providerId"] = json!("hidden-provider");
    let (row, audit) = refuse_once(
        &harness,
        NATIVE_TURN,
        body,
        "gateway_native_chat",
        "unknown",
        true,
    )
    .await
    .expect("refuse_once");
    assert_eq!(row.provider, "unknown");
    assert_eq!(audit.model_id, "unknown");
    assert_eq!(audit.provider_id, "unknown");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_REDIS_URL"]
async fn an_unauthenticated_request_is_rejected_and_writes_nothing() {
    let harness = unreachable_database_harness()
        .await
        .expect("unreachable_database_harness");
    for (path, body, token) in [
        (NATIVE_TURN, native_chat(UNENTITLED_MODEL), None),
        (
            "/v1/chat/completions",
            openai_chat(UNENTITLED_MODEL, false),
            None,
        ),
        (
            NATIVE_TURN,
            native_chat(UNENTITLED_MODEL),
            Some("igk_not_a_real_key_000000000000000000"),
        ),
        ("/v1/embeddings", embeddings(UNENTITLED_MODEL), None),
    ] {
        let reply = harness.post(path, token, body).await.expect("reply");
        assert_eq!(
            reply.status,
            StatusCode::UNAUTHORIZED,
            "{path}: {}",
            reply.text()
        );
        assert_ne!(reply.error_code(), Some("model_not_available"));
    }
    let (sentinel, _) = refuse_without_clearing(
        &harness,
        NATIVE_TURN,
        native_chat(UNENTITLED_MODEL),
        "gateway_native_chat",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_without_clearing");
    let rows = harness.rows();
    let audits = harness.audits();
    assert_eq!(rows.len(), 1, "only the authenticated sentinel is recorded");
    assert_eq!(
        audits.len(),
        1,
        "only the authenticated sentinel is audited"
    );
    assert_eq!(rows[0].request_id, sentinel.request_id);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, migrated) and GATEWAY_TEST_REDIS_URL"]
async fn retry_edit_and_chat_refusals_write_no_conversation_state() {
    let db = Db::connect(&require_env(DATABASE_URL_ENV).expect("database url"), 4)
        .await
        .expect("gateway test database");
    let harness = harness(db).await.expect("harness");

    let new_session = Uuid::new_v4();
    refuse_once(
        &harness,
        &format!("/api/v1/sessions/{new_session}/turns"),
        native_chat(UNENTITLED_MODEL),
        "gateway_native_chat",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_once");
    assert!(
        !session_exists(&harness, new_session)
            .await
            .expect("session_exists"),
        "a refused turn must not provision a session"
    );

    let (session, user_turn, assistant_turn) = seeded_turn(&harness).await.expect("seeded_turn");
    let before = message_count(&harness, session)
        .await
        .expect("message_count");

    let (_, retry_audit) = refuse_once(
        &harness,
        &format!("/api/v1/sessions/{session}/messages/{assistant_turn}/retries"),
        json!({ "model": UNENTITLED_MODEL }),
        "gateway_native_retry",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_once");
    assert_eq!(retry_audit.session_id, Some(session.to_string()));

    let (_, edit_audit) = refuse_once(
        &harness,
        &format!("/api/v1/sessions/{session}/messages/{user_turn}/edits"),
        json!({ "content": "edited question", "model": UNENTITLED_MODEL }),
        "gateway_native_edit",
        UNENTITLED_MODEL,
        true,
    )
    .await
    .expect("refuse_once");
    assert_eq!(edit_audit.session_id, Some(session.to_string()));

    assert_eq!(
        message_count(&harness, session)
            .await
            .expect("message_count"),
        before,
        "a refusal must not persist a turn"
    );
    harness.assert_no_downstream_work();
}

fn plain_openai_chat(model: &str) -> Value {
    json!({
        "model": model,
        "stream": false,
        "messages": [{ "role": "user", "content": PROMPT_CANARY }],
    })
}

async fn assert_turn_denial(
    harness: &Harness,
    path: &str,
    body: Value,
    surface: &str,
    expected: (&str, &str, &str, AuditOutcome),
) -> anyhow::Result<()> {
    harness.clear();
    let reply = harness.authed(path, body).await?;
    let (outcome, error_class, error_code, audit_outcome) = expected;
    let (status, wire_code) = if error_code == "quota_exceeded" {
        (StatusCode::TOO_MANY_REQUESTS, "quota_exceeded")
    } else {
        (StatusCode::UNPROCESSABLE_ENTITY, "content_policy_blocked")
    };
    assert_eq!(reply.status, status, "{surface}: {}", reply.text());
    assert_eq!(
        reply.error_code(),
        Some(wire_code),
        "{surface}: {}",
        reply.text()
    );
    let (rows, audits) = harness.settled(1, 1).await;
    assert_eq!(rows.len(), 1, "{surface}: exactly one request-log row");
    assert_eq!(audits.len(), 1, "{surface}: exactly one audit event");
    let row = &rows[0];
    assert_eq!(row.source_surface, surface);
    assert_eq!(row.outcome, outcome);
    assert_eq!(row.error_class, error_class);
    assert_eq!(row.error_code.as_deref(), Some(error_code));
    assert_eq!(row.model, ENTITLED_MODEL);
    assert_eq!(row.provider, PROVIDER);
    assert!(row.latency_ms.is_some());
    assert_eq!(row.input_tokens, None);
    let serialised = serde_json::to_string(row).context("row json")?;
    assert!(!serialised.contains(PROMPT_CANARY));
    let audit = &audits[0];
    assert_eq!(
        std::mem::discriminant(&audit.outcome),
        std::mem::discriminant(&audit_outcome),
        "{surface}"
    );
    assert_eq!(audit.request_id, row.request_id);
    assert_eq!(audit.model_id, row.model);
    assert_eq!(audit.provider_id, row.provider);
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, migrated) and GATEWAY_TEST_REDIS_URL"]
async fn content_policy_and_quota_refusals_write_one_row_and_one_audit_on_both_wires() {
    let db = Db::connect(&require_env(DATABASE_URL_ENV).expect("database url"), 4)
        .await
        .expect("gateway test database");
    let harness = harness(db).await.expect("harness");
    let wires: [(&str, WireBody, &str); 2] = [
        (NATIVE_TURN, native_chat, "gateway_native_chat"),
        ("/v1/chat/completions", plain_openai_chat, "gateway_chat"),
    ];
    for (path, body, surface) in wires {
        harness.observed.deny_content.store(true, Ordering::SeqCst);
        harness.observed.deny_quota.store(false, Ordering::SeqCst);
        assert_turn_denial(
            &harness,
            path,
            body(ENTITLED_MODEL),
            surface,
            (
                "policy_denied",
                "content_policy",
                "content_policy_denied",
                AuditOutcome::PolicyDenied,
            ),
        )
        .await
        .expect("assert_turn_denial");

        harness.observed.deny_content.store(false, Ordering::SeqCst);
        harness.observed.deny_quota.store(true, Ordering::SeqCst);
        assert_turn_denial(
            &harness,
            path,
            body(ENTITLED_MODEL),
            surface,
            (
                "rate_limited",
                "rate_limit",
                "quota_exceeded",
                AuditOutcome::QuotaExceeded,
            ),
        )
        .await
        .expect("assert_turn_denial");
    }
    harness.observed.deny_quota.store(false, Ordering::SeqCst);
}
