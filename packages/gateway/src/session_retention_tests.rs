use std::sync::atomic::Ordering;

use chrono::TimeZone;

use super::*;
use crate::admin::ContextPolicyManaged;
use crate::web::test_admin::CountingAdmin;

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::now_v7())
}

fn unreachable_db() -> Db {
    Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test").expect("lazy pool")
}

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 10, 3, 12, 0, 0)
        .single()
        .expect("valid time")
}

#[test]
fn the_cutoff_is_the_configured_number_of_days_ago() {
    assert_eq!(retention_cutoff(None, now()), None);
    assert_eq!(retention_cutoff(Some(0), now()), None);
    assert_eq!(retention_cutoff(Some(3651), now()), None);
    assert_eq!(
        retention_cutoff(Some(30), now()),
        Some(
            Utc.with_ymd_and_hms(2026, 9, 3, 12, 0, 0)
                .single()
                .expect("valid")
        )
    );
}

#[test]
fn the_sweep_runs_at_most_hourly_in_batches_of_500() {
    assert_eq!(SWEEP_INTERVAL, Duration::from_secs(3600));
    assert_eq!(PURGE_BATCH_SIZE, 500);
}

#[tokio::test]
async fn a_tenant_is_claimed_once_per_interval() {
    let sweeper = SessionRetentionSweeper::default();
    let first = tenant();
    assert!(sweeper.claim(first).await);
    assert!(!sweeper.claim(first).await);
    assert!(sweeper.claim(tenant()).await);
}

#[tokio::test]
async fn no_policy_or_an_unreachable_console_never_touches_the_database() {
    let sweeper = SessionRetentionSweeper::default();
    let admin = CountingAdmin::serving(None);
    let purged = sweeper
        .sweep(&unreachable_db(), &admin, tenant(), now(), &[])
        .await
        .expect("an unreachable console means no purge, not an error");
    assert_eq!(purged.total, 0);
    assert_eq!(admin.context_calls.load(Ordering::SeqCst), 1);

    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(ContextPolicyManaged::default()));
    let purged = sweeper
        .sweep(&unreachable_db(), &admin, tenant(), now(), &[])
        .await
        .expect("no retention set means no purge");
    assert_eq!(purged.total, 0);
}

#[tokio::test]
async fn the_purge_never_acts_on_a_stale_last_good_policy() {
    let id = tenant();
    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(ContextPolicyManaged {
        gateway_session_retention_days: Some(30),
        ..ContextPolicyManaged::default()
    }));
    let cache = crate::context_policy::ContextPolicyCache::with_timings(
        Duration::from_millis(1),
        Duration::from_millis(1),
    );
    let primed = crate::context_policy::for_turn(&cache, &admin, id).await;
    assert_eq!(primed.session_retention_days(), Some(30));
    admin.serve_context_policy(None);
    tokio::time::sleep(Duration::from_millis(5)).await;
    let compaction_view = crate::context_policy::for_turn(&cache, &admin, id).await;
    assert_eq!(
        compaction_view.session_retention_days(),
        Some(30),
        "compaction may keep using the last good policy"
    );

    let sweeper = SessionRetentionSweeper::default();
    let purged = sweeper
        .sweep(&unreachable_db(), &admin, id, now(), &[])
        .await
        .expect("a failed fresh fetch skips the purge instead of using last good");
    assert_eq!(purged.total, 0);
}

#[tokio::test]
async fn a_configured_retention_reaches_the_database() {
    let sweeper = SessionRetentionSweeper::default();
    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(ContextPolicyManaged {
        gateway_session_retention_days: Some(30),
        ..ContextPolicyManaged::default()
    }));
    let id = tenant();
    let result = sweeper
        .sweep(&unreachable_db(), &admin, id, now(), &[])
        .await;
    assert!(
        result.is_err(),
        "with retention set the sweep must attempt the purge"
    );
    let again = sweeper
        .sweep(&unreachable_db(), &admin, id, now(), &[])
        .await
        .expect("the claimed tenant is skipped until the interval passes");
    assert_eq!(again.total, 0);
}

fn report() -> PurgeReport {
    let alice = uuid::Uuid::from_u128(1);
    let bob = uuid::Uuid::from_u128(2);
    PurgeReport {
        total: 5,
        per_user: [(alice, 3), (bob, 2)].into_iter().collect(),
        ..PurgeReport::default()
    }
}

#[test]
fn the_audit_is_a_distinct_system_action_with_per_user_counts_and_the_cutoff() {
    let cutoff = now() - chrono::Duration::days(30);
    let event = retention_audit_event(cutoff, 30, &report());
    let json = serde_json::to_value(&event).expect("serialise");
    assert_eq!(json["action"], "gateway.session_retention.purge");
    assert_eq!(json["initiatedBy"], "system");
    assert_eq!(json["sessionsPurged"], 5);
    assert_eq!(json["retentionDays"], 30);
    assert_eq!(json["cutoff"], serde_json::json!(cutoff));
    assert_eq!(
        json["users"],
        serde_json::json!([
            { "userId": uuid::Uuid::from_u128(1).to_string(), "sessionsPurged": 3 },
            { "userId": uuid::Uuid::from_u128(2).to_string(), "sessionsPurged": 2 },
        ])
    );
    assert_eq!(json["usersTruncated"], false);
    let keys: Vec<&String> = json.as_object().expect("object").keys().collect();
    for forbidden in ["sessionIds", "title", "content", "operatorEmail", "tenant"] {
        assert!(
            !keys.iter().any(|key| key.contains(forbidden)),
            "{forbidden}"
        );
    }
}

#[test]
fn a_batch_event_carries_the_key_derived_from_the_sweep_and_the_batch() {
    let sweep = uuid::Uuid::now_v7();
    let first = uuid::Uuid::new_v5(&sweep, &0u64.to_be_bytes());
    let second = uuid::Uuid::new_v5(&sweep, &1u64.to_be_bytes());
    assert_ne!(first, second);
    let event = retention_batch_event(first, now(), 30, &report());
    assert_eq!(event.request_id, first);
    assert_eq!(event.sessions_purged, 5);
    assert_eq!(
        retention_batch_event(first, now(), 30, &report()).request_id,
        event.request_id
    );
}

#[test]
fn a_huge_purge_caps_the_user_list_and_says_so() {
    let per_user = (0..(MAX_AUDITED_USERS as u128 + 5))
        .map(|index| (uuid::Uuid::from_u128(index + 1), 1))
        .collect();
    let big = PurgeReport {
        total: MAX_AUDITED_USERS as u64 + 5,
        per_user,
        ..PurgeReport::default()
    };
    let event = retention_audit_event(now(), 7, &big);
    assert_eq!(event.users.len(), MAX_AUDITED_USERS);
    assert!(event.users_truncated);
    assert_eq!(event.sessions_purged, MAX_AUDITED_USERS as u64 + 5);
}

#[tokio::test]
async fn the_audit_is_handed_over_once_and_never_retried_in_memory() {
    let admin = CountingAdmin::serving(None);
    let event = retention_audit_event(now(), 30, &report());
    let outcome = record_retention_audit(&admin, event).await;
    assert_eq!(outcome, AuditDelivery::Recorded);
    assert_eq!(admin.retention_audit_attempts.load(Ordering::SeqCst), 1);
    assert_eq!(admin.retention_audits.lock().expect("lock").len(), 1);
}

#[tokio::test]
async fn a_refused_hand_over_is_reported_as_lost_without_an_in_memory_retry() {
    let admin = CountingAdmin::serving(None);
    admin.fail_retention_audits(10);
    let event = retention_audit_event(now(), 30, &report());
    let outcome = record_retention_audit(&admin, event).await;
    assert_eq!(outcome, AuditDelivery::Lost);
    assert_eq!(admin.retention_audit_attempts.load(Ordering::SeqCst), 1);
    assert!(admin.retention_audits.lock().expect("lock").is_empty());
}

#[tokio::test]
async fn a_console_without_the_retention_route_posts_nothing_else() {
    let admin = CountingAdmin::serving(None);
    admin.without_retention_audit_endpoint();
    let event = retention_audit_event(now(), 30, &report());
    let outcome = record_retention_audit(&admin, event).await;
    assert_eq!(outcome, AuditDelivery::Lost);
    assert_eq!(admin.retention_audit_attempts.load(Ordering::SeqCst), 1);
    assert!(admin.crypto_audits.lock().expect("lock").is_empty());
    assert!(admin.retention_audits.lock().expect("lock").is_empty());
}

#[test]
fn the_report_counts_deleted_sessions_per_owner() {
    let alice = uuid::Uuid::from_u128(1);
    let bob = uuid::Uuid::from_u128(2);
    let mut report = PurgeReport::default();
    report.absorb(vec![alice, bob, alice]);
    report.absorb(vec![alice]);
    assert_eq!(report.total, 4);
    assert_eq!(report.per_user.get(&alice), Some(&3));
    assert_eq!(report.per_user.get(&bob), Some(&1));
}

const CONSOLE_SCHEMA: &str =
    include_str!("../../platform-core/src/schemas/session-retention-audit.ts");

#[test]
fn the_audit_payload_matches_the_console_schema_field_for_field() {
    let event = retention_audit_event(now(), 30, &report());
    let json = serde_json::to_value(&event).expect("serialise");
    let mut keys: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "action",
            "cutoff",
            "initiatedBy",
            "requestId",
            "retentionDays",
            "sessionsPurged",
            "users",
            "usersTruncated",
        ]
    );
    for key in keys {
        assert!(
            CONSOLE_SCHEMA.contains(&format!("{key}:")),
            "the console schema has no {key}"
        );
    }
    assert!(CONSOLE_SCHEMA.contains("PURGE_ACTION = \"gateway.session_retention.purge\""));
    assert!(CONSOLE_SCHEMA.contains("SYSTEM_INITIATOR = \"system\""));
    assert!(CONSOLE_SCHEMA.contains(&format!("MAX_USERS = {MAX_AUDITED_USERS}")));
    let user = &json["users"][0];
    let mut user_keys: Vec<&str> = user
        .as_object()
        .expect("user object")
        .keys()
        .map(String::as_str)
        .collect();
    user_keys.sort_unstable();
    assert_eq!(user_keys, ["sessionsPurged", "userId"]);
    let cutoff = json["cutoff"].as_str().expect("cutoff string");
    assert!(chrono::DateTime::parse_from_rfc3339(cutoff).is_ok());
}
