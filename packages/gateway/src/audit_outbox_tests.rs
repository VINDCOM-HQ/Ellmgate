use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use reqwest::StatusCode as WireStatus;

use super::*;
use crate::admin::{AuditOutcome, SessionDeleteScope};

const MIGRATION: &str = include_str!("../migrations/1011_gateway_audit_outbox.sql");
const ROLLBACK: &str = include_str!("../migrations/rollback/1011_gateway_audit_outbox.down.sql");
const HARDENING: &str = include_str!("../migrations/1012_gateway_audit_outbox_hardening.sql");
const HARDENING_ROLLBACK: &str =
    include_str!("../migrations/rollback/1012_gateway_audit_outbox_hardening.down.sql");

fn chat_event() -> AuditEvent {
    AuditEvent {
        user_id: UserId::new(Uuid::now_v7()),
        request_id: Uuid::now_v7(),
        model_id: "gpt-test".into(),
        provider_id: "openai".into(),
        prompt_tokens: 12,
        completion_tokens: 4,
        outcome: AuditOutcome::Success,
        duration_ms: 30,
        actor_email: None,
        ip_address: None,
        user_agent: None,
        integration_key_id: None,
        auth_method: Some("oidc".into()),
        wire_user_hash: None,
        session_id: Some(Uuid::now_v7().to_string()),
        llm_tool_call_count: 1,
        attachment_count: 0,
        attachment_bytes: 0,
        record_metrics: false,
    }
}

fn tool_event() -> ToolApprovalAuditEvent {
    ToolApprovalAuditEvent {
        approval_id: Uuid::now_v7(),
        request_id: Uuid::now_v7(),
        action: "gateway.tool_approval.allowed_once",
        user_id: UserId::new(Uuid::now_v7()),
        session_id: Some(Uuid::now_v7()),
        tool_name: Some("shell".into()),
        server_name: Some("local".into()),
        auth_method: "oidc",
        integration_key_id: None,
        occurred_at: chrono::Utc::now(),
        refusal_class: None,
        blocks: None,
        block_limit: None,
    }
}

fn retention_event() -> SessionRetentionAuditEvent {
    SessionRetentionAuditEvent {
        request_id: Uuid::now_v7(),
        action: crate::admin::SESSION_RETENTION_PURGE_ACTION.into(),
        initiated_by: crate::admin::SESSION_RETENTION_SYSTEM_INITIATOR.into(),
        cutoff: chrono::Utc::now(),
        retention_days: 30,
        sessions_purged: 2,
        users: Vec::new(),
        users_truncated: false,
    }
}

fn kek() -> RootKek {
    RootKek::from_secret(&secrecy::SecretString::from("o".repeat(32)))
        .unwrap_or_else(|error| panic!("{error}"))
}

fn json_keys(record: &AuditRecord) -> Vec<String> {
    let value: serde_json::Value =
        serde_json::from_slice(record.body()).unwrap_or_else(|error| panic!("{error}"));
    value
        .as_object()
        .map(|object| object.keys().cloned().collect())
        .unwrap_or_default()
}

#[test]
fn every_kind_round_trips_and_is_allowed_by_the_migration() {
    for kind in AuditKind::ALL {
        assert_eq!(AuditKind::parse(kind.as_str()), Some(kind));
        assert!(HARDENING.contains(&format!("'{}'", kind.as_str())));
        assert!(kind.console_path().starts_with("/internal/v1/gateway/"));
    }
    for kind in AuditKind::DROPPABLE {
        assert!(MIGRATION.contains(&format!("'{}'", kind.as_str())));
        assert!(!kind.is_reserved());
    }
    for reason in DropReason::ALL {
        assert!(HARDENING.contains(&format!("'{}'", reason.as_str())));
    }
    assert!(AuditKind::AuditDropped.is_reserved());
    assert!(!AuditKind::DROPPABLE.contains(&AuditKind::AuditDropped));
    assert_eq!(AuditKind::parse("session_download"), None);
}

#[test]
fn the_hardening_migration_wraps_the_scope_functions_and_forces_rls_on_the_drop_counts() {
    assert!(!HARDENING.contains("--"));
    assert!(HARDENING.contains("ALTER TABLE gateway_audit_drops FORCE ROW LEVEL SECURITY"));
    assert!(!HARDENING.contains("= gw_tenant()"));
    assert_eq!(HARDENING.matches("(SELECT gw_tenant())").count(), 4);
    assert!(HARDENING.contains("first_parked_at"));
    assert!(HARDENING_ROLLBACK.contains("DROP TABLE IF EXISTS gateway_audit_drops"));
    assert!(HARDENING_ROLLBACK.contains("version = 1012"));
    assert!(
        HARDENING_ROLLBACK
            .contains("DELETE FROM gateway_audit_outbox WHERE kind = 'audit_dropped'")
    );
}

#[test]
fn a_drop_summary_totals_its_entries_and_spans_their_window() {
    let early = chrono::Utc::now() - chrono::Duration::minutes(5);
    let late = chrono::Utc::now();
    let entry =
        |kind: &str, reason: &str, dropped: u64, first, last| crate::admin::AuditDroppedEntry {
            kind: kind.into(),
            reason: reason.into(),
            dropped,
            first_dropped_at: first,
            last_dropped_at: last,
        };
    let summary = AuditDroppedEvent::summarise(
        Uuid::now_v7(),
        vec![
            entry("chat_outcome", "outbox_full", 4, early, late),
            entry("tool_approval", "undeliverable", 1, late, late),
        ],
    )
    .unwrap_or_else(|| panic!("summary"));
    assert_eq!(summary.dropped, 5);
    assert_eq!(summary.first_dropped_at, early);
    assert_eq!(summary.last_dropped_at, late);
    assert_eq!(summary.action, "gateway.audit.dropped");
    assert!(AuditDroppedEvent::summarise(Uuid::now_v7(), Vec::new()).is_none());
    let record = AuditRecord::audit_dropped(&summary).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.kind(), AuditKind::AuditDropped);
    assert_eq!(record.event_key(), summary.request_id.to_string());
    assert_eq!(record.user(), UserId::new(Uuid::nil()));
    let mut keys = json_keys(&record);
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "action",
            "dropped",
            "entries",
            "firstDroppedAt",
            "lastDroppedAt",
            "requestId"
        ]
    );
}

const _: () = assert!(EXACT_COUNT_FROM < MAX_PENDING && EXACT_COUNT_FROM >= MAX_PENDING / 2);

#[test]
fn the_migration_forces_row_level_security_and_the_rollback_removes_its_ledger_row() {
    assert!(MIGRATION.contains("ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY"));
    assert!(MIGRATION.contains("gateway_deployment_binding"));
    assert!(MIGRATION.contains("app.audit_outbox_worker"));
    assert!(!MIGRATION.contains("--"));
    assert!(ROLLBACK.contains("DROP TABLE IF EXISTS gateway_audit_outbox"));
    assert!(ROLLBACK.contains("version = 1011"));
}

#[test]
fn each_record_is_keyed_by_the_id_the_console_deduplicates_on() {
    let chat = chat_event();
    let record = AuditRecord::chat_outcome(&chat).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.kind(), AuditKind::ChatOutcome);
    assert_eq!(record.event_key(), chat.request_id.to_string());
    assert_eq!(record.user(), chat.user_id);

    let tool = tool_event();
    let record = AuditRecord::tool_approval(&tool).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.event_key(), tool.approval_id.to_string());
    assert_eq!(record.user(), tool.user_id);

    let deletion =
        SessionDeleteAuditEvent::new(UserId::new(Uuid::now_v7()), SessionDeleteScope::One, 1, 0);
    let record = AuditRecord::session_delete(&deletion).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.event_key(), deletion.request_id.to_string());

    let retention = retention_event();
    let record =
        AuditRecord::session_retention(&retention).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.event_key(), retention.request_id.to_string());
    assert_eq!(record.user(), UserId::new(Uuid::nil()));
}

#[test]
fn the_stored_body_is_exactly_the_wire_body_and_carries_no_content() {
    let chat = chat_event();
    let record = AuditRecord::chat_outcome(&chat).unwrap_or_else(|error| panic!("{error}"));
    let wire = serde_json::to_vec(&chat).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(record.body(), wire.as_slice());
    for record in [
        record,
        AuditRecord::tool_approval(&tool_event()).unwrap_or_else(|error| panic!("{error}")),
        AuditRecord::session_retention(&retention_event())
            .unwrap_or_else(|error| panic!("{error}")),
    ] {
        for key in json_keys(&record) {
            let lower = key.to_ascii_lowercase();
            assert!(!lower.contains("content"), "{key}");
            assert!(!lower.contains("title"), "{key}");
            assert!(!lower.contains("message"), "{key}");
            assert!(
                lower == "prompttokens" || !lower.contains("prompt"),
                "{key}"
            );
        }
    }
}

#[test]
fn an_event_larger_than_the_console_accepts_is_refused_before_it_is_stored() {
    let mut chat = chat_event();
    chat.user_agent = Some("u".repeat(MAX_PAYLOAD_BYTES + 1));
    assert!(AuditRecord::chat_outcome(&chat).is_err());
}

#[test]
fn the_sealed_body_is_bound_to_tenant_user_kind_and_key() {
    let kek = kek();
    let tenant = TenantId::new(Uuid::now_v7());
    let record = AuditRecord::chat_outcome(&chat_event()).unwrap_or_else(|error| panic!("{error}"));
    let sealed = seal_body(&kek, tenant, &record).unwrap_or_else(|error| panic!("{error}"));
    let opened = open_body(
        &kek,
        tenant,
        record.user(),
        record.kind(),
        record.event_key(),
        &sealed,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(opened, record.body());
    let other_tenant = TenantId::new(Uuid::now_v7());
    let other_user = UserId::new(Uuid::now_v7());
    assert!(
        open_body(
            &kek,
            other_tenant,
            record.user(),
            record.kind(),
            record.event_key(),
            &sealed
        )
        .is_err()
    );
    assert!(
        open_body(
            &kek,
            tenant,
            other_user,
            record.kind(),
            record.event_key(),
            &sealed
        )
        .is_err()
    );
    assert!(
        open_body(
            &kek,
            tenant,
            record.user(),
            AuditKind::SessionDelete,
            record.event_key(),
            &sealed
        )
        .is_err()
    );
    assert!(
        open_body(
            &kek,
            tenant,
            record.user(),
            record.kind(),
            "another",
            &sealed
        )
        .is_err()
    );
}

#[test]
fn retries_back_off_exponentially_with_jitter_up_to_five_minutes() {
    let unavailable = Delivery::Retry { retry_after: None };
    for _ in 0..50 {
        assert_eq!(retry_delay_seconds(0, &unavailable), 1);
        assert!((6..=9).contains(&retry_delay_seconds(3, &unavailable)));
        assert!((204..=360).contains(&retry_delay_seconds(30, &unavailable)));
    }
}

#[test]
fn a_console_wait_is_honoured_within_an_hour_and_a_rejection_is_parked() {
    let asked = Delivery::Retry {
        retry_after: Some(Duration::from_secs(90)),
    };
    assert_eq!(retry_delay_seconds(0, &asked), 90);
    let too_long = Delivery::Retry {
        retry_after: Some(Duration::from_secs(86_400)),
    };
    assert_eq!(retry_delay_seconds(0, &too_long), 3600);
    assert_eq!(
        retry_delay_seconds(0, &Delivery::Rejected { status: 400 }),
        PARKED_RETRY_SECONDS
    );
    assert_eq!(
        retry_delay_seconds(0, &Delivery::Unreadable),
        PARKED_RETRY_SECONDS
    );
}

#[test]
fn console_wide_answers_stop_the_batch_and_only_per_row_answers_park() {
    for status in [500, 502, 503, 504, 408, 425, 429, 401, 403, 404, 405] {
        let status = WireStatus::from_u16(status).unwrap_or_else(|error| panic!("{error}"));
        assert!(
            matches!(
                classify(status, None, None, MissingRoute::Retry),
                Delivery::Retry { .. }
            ),
            "{status}"
        );
    }
    assert!(matches!(
        classify(
            WireStatus::CONFLICT,
            Some("idempotency_key_in_progress"),
            None,
            MissingRoute::Retry
        ),
        Delivery::Retry { .. }
    ));
    assert_eq!(
        classify(
            WireStatus::CONFLICT,
            Some("idempotency_key_reused"),
            None,
            MissingRoute::Retry
        ),
        Delivery::Rejected { status: 409 }
    );
    for status in [400, 413, 422] {
        let wire = WireStatus::from_u16(status).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(
            classify(wire, None, None, MissingRoute::Retry),
            Delivery::Rejected { status }
        );
    }
}

#[test]
fn only_the_reserved_summary_parks_on_a_missing_route() {
    assert_eq!(
        classify(WireStatus::NOT_FOUND, None, None, MissingRoute::Park),
        Delivery::Rejected { status: 404 }
    );
    assert_eq!(AuditKind::AuditDropped.missing_route(), MissingRoute::Park);
    for kind in AuditKind::DROPPABLE {
        assert_eq!(kind.missing_route(), MissingRoute::Retry);
    }
}

#[test]
fn the_claim_lease_outlasts_a_whole_batch_of_timed_out_posts() {
    let worst_case = POST_TIMEOUT.as_secs() * u64::try_from(BATCH_SIZE).unwrap_or(u64::MAX);
    assert!(u64::try_from(CLAIM_LEASE_SECONDS).unwrap_or(0) > worst_case);
}

type Seen = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

async fn console(status: StatusCode, reply: &'static str) -> (String, Seen) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let addr = listener
        .local_addr()
        .unwrap_or_else(|error| panic!("{error}"));
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let calls = seen.clone();
    let app = Router::new().route(
        "/internal/v1/gateway/audit-events",
        post(move |headers: HeaderMap, body: axum::body::Bytes| {
            let calls = calls.clone();
            async move {
                let key = headers
                    .get("idempotency-key")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                calls
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push((key, body.to_vec()));
                (status, reply)
            }
        }),
    );
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, app).await {
            panic!("{error}");
        }
    });
    (format!("http://{addr}"), seen)
}

#[tokio::test]
async fn a_post_carries_the_event_key_and_the_stored_bytes_and_reads_the_answer() {
    let record = AuditRecord::chat_outcome(&chat_event()).unwrap_or_else(|error| panic!("{error}"));
    let path = record.kind().console_path();
    let (base, seen) = console(StatusCode::ACCEPTED, r#"{"data":{"accepted":1}}"#).await;
    let http = reqwest::Client::new();
    let delivered = delivery::post(
        &http,
        &format!("{base}{path}"),
        "Bearer t",
        record.event_key(),
        record.body().to_vec(),
        MissingRoute::Retry,
    )
    .await;
    assert_eq!(delivered, Delivery::Delivered);
    let calls = seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    assert_eq!(
        calls,
        vec![(record.event_key().to_string(), record.body().to_vec())]
    );

    let (base, _) = console(StatusCode::SERVICE_UNAVAILABLE, "").await;
    let retried = delivery::post(
        &http,
        &format!("{base}{path}"),
        "Bearer t",
        record.event_key(),
        record.body().to_vec(),
        MissingRoute::Retry,
    )
    .await;
    assert!(matches!(retried, Delivery::Retry { .. }));

    let (base, _) = console(StatusCode::ACCEPTED, "not the contract").await;
    let malformed = delivery::post(
        &http,
        &format!("{base}{path}"),
        "Bearer t",
        record.event_key(),
        record.body().to_vec(),
        MissingRoute::Retry,
    )
    .await;
    assert!(matches!(malformed, Delivery::Retry { .. }));

    let (base, _) = console(StatusCode::BAD_REQUEST, "{}").await;
    let rejected = delivery::post(
        &http,
        &format!("{base}{path}"),
        "Bearer t",
        record.event_key(),
        record.body().to_vec(),
        MissingRoute::Retry,
    )
    .await;
    assert_eq!(rejected, Delivery::Rejected { status: 400 });
}
