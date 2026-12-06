use std::sync::atomic::Ordering;
use std::time::Duration;

use super::cache::{ContextPolicyCache, FAILURE_BACKOFF, POLICY_TTL};
use super::for_turn;
use crate::admin::{CompactionModelRef, ContextPolicyManaged};
use crate::ids::TenantId;
use crate::web::test_admin::CountingAdmin;

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::now_v7())
}

fn policy(percent: u8, days: u32) -> ContextPolicyManaged {
    ContextPolicyManaged {
        auto_compaction: true,
        compaction_threshold_percent: Some(percent),
        compaction_model: None,
        gateway_session_retention_days: Some(days),
    }
}

#[test]
fn the_cache_timings_match_the_contract() {
    assert_eq!(POLICY_TTL, Duration::from_secs(30));
    assert_eq!(FAILURE_BACKOFF, Duration::from_secs(5));
}

#[test]
fn the_default_policy_is_todays_behaviour() {
    let policy = ContextPolicyManaged::default();
    assert!(policy.auto_compaction);
    assert_eq!(policy.threshold_ratio(), None);
    assert_eq!(policy.compaction_model, None);
    assert_eq!(policy.session_retention_days(), None);
}

#[test]
fn the_wire_shape_deserialises_with_nulls_as_defaults() {
    let empty: ContextPolicyManaged = serde_json::from_str(
        r#"{"autoCompaction":null,"compactionThresholdPercent":null,"compactionModel":null,"gatewaySessionRetentionDays":null}"#,
    )
    .expect("nulls");
    assert_eq!(empty, ContextPolicyManaged::default());
    let missing: ContextPolicyManaged = serde_json::from_str("{}").expect("empty object");
    assert_eq!(missing, ContextPolicyManaged::default());
    let full: ContextPolicyManaged = serde_json::from_str(
        r#"{"autoCompaction":false,"compactionThresholdPercent":70,"compactionModel":{"providerId":"openai","modelId":"gpt-5-mini"},"gatewaySessionRetentionDays":30}"#,
    )
    .expect("full");
    assert!(!full.auto_compaction);
    assert_eq!(full.threshold_ratio(), Some(0.7));
    assert_eq!(
        full.compaction_model,
        Some(CompactionModelRef {
            provider_id: "openai".into(),
            model_id: "gpt-5-mini".into(),
        })
    );
    assert_eq!(full.session_retention_days(), Some(30));
}

#[test]
fn out_of_range_values_fall_back_to_the_defaults() {
    let low = ContextPolicyManaged {
        compaction_threshold_percent: Some(10),
        gateway_session_retention_days: Some(0),
        ..ContextPolicyManaged::default()
    };
    assert_eq!(low.threshold_ratio(), None);
    assert_eq!(low.session_retention_days(), None);
    let high = ContextPolicyManaged {
        compaction_threshold_percent: Some(99),
        gateway_session_retention_days: Some(4000),
        ..ContextPolicyManaged::default()
    };
    assert_eq!(high.threshold_ratio(), None);
    assert_eq!(high.session_retention_days(), None);
}

#[tokio::test]
async fn a_loaded_policy_is_cached_per_tenant() {
    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(policy(70, 30)));
    let cache = ContextPolicyCache::default();
    let first = tenant();
    let second = tenant();
    for _ in 0..3 {
        let loaded = cache.resolve(&admin, first).await.expect("policy");
        assert_eq!(loaded.compaction_threshold_percent, Some(70));
    }
    assert_eq!(admin.context_calls.load(Ordering::SeqCst), 1);
    cache.resolve(&admin, second).await.expect("policy");
    assert_eq!(admin.context_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_policy_that_never_loaded_means_todays_behaviour_and_no_purge() {
    let admin = CountingAdmin::serving(None);
    let cache = ContextPolicyCache::default();
    let id = tenant();
    assert!(cache.resolve(&admin, id).await.is_none());
    let turn = for_turn(&cache, &admin, id).await;
    assert_eq!(turn, ContextPolicyManaged::default());
    assert_eq!(turn.session_retention_days(), None);
    assert_eq!(
        admin.context_calls.load(Ordering::SeqCst),
        1,
        "a failure backs off instead of hammering the console"
    );
}

#[tokio::test]
async fn a_failed_refresh_serves_the_last_good_policy() {
    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(policy(60, 7)));
    let cache =
        ContextPolicyCache::with_timings(Duration::from_millis(50), Duration::from_secs(60));
    let id = tenant();
    cache.resolve(&admin, id).await.expect("initial load");
    admin.serve_context_policy(None);
    tokio::time::sleep(Duration::from_millis(120)).await;
    let fallback = cache.resolve(&admin, id).await.expect("last good");
    assert_eq!(fallback.gateway_session_retention_days, Some(7));
    let again = for_turn(&cache, &admin, id).await;
    assert_eq!(again.compaction_threshold_percent, Some(60));
    assert_eq!(admin.context_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_refresh_after_expiry_picks_up_the_new_policy() {
    let admin = CountingAdmin::serving(None);
    admin.serve_context_policy(Some(policy(60, 7)));
    let cache =
        ContextPolicyCache::with_timings(Duration::from_millis(50), Duration::from_millis(10));
    let id = tenant();
    cache.resolve(&admin, id).await.expect("first");
    admin.serve_context_policy(Some(policy(90, 365)));
    tokio::time::sleep(Duration::from_millis(120)).await;
    let refreshed = cache.resolve(&admin, id).await.expect("refreshed");
    assert_eq!(refreshed.compaction_threshold_percent, Some(90));
}
