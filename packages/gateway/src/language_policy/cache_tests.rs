use std::sync::atomic::Ordering;
use std::time::Duration;

use super::cache::LanguagePolicyCache;
use super::{TurnLanguagePolicy, for_turn};
use crate::admin::LanguagePolicyManaged;
use crate::ids::TenantId;
use crate::web::test_admin::CountingAdmin;

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::now_v7())
}

fn active(language: &str) -> LanguagePolicyManaged {
    LanguagePolicyManaged {
        language: language.into(),
        forbidden_characters: vec!["\u{2014}".into()],
        enabled: true,
        ..LanguagePolicyManaged::default()
    }
}

#[tokio::test]
async fn a_loaded_policy_is_cached_per_tenant() {
    let admin = CountingAdmin::serving(None);
    admin.serve_language_policy(Some(active("en-AU")));
    let cache = LanguagePolicyCache::default();
    let first = tenant();
    let second = tenant();
    for _ in 0..3 {
        let policy = cache.resolve(&admin, first).await.expect("policy");
        assert_eq!(policy.language, "en-AU");
    }
    assert_eq!(admin.language_calls.load(Ordering::SeqCst), 1);
    cache.resolve(&admin, second).await.expect("policy");
    assert_eq!(admin.language_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_policy_that_never_loaded_fails_open() {
    let admin = CountingAdmin::serving(None);
    let cache = LanguagePolicyCache::default();
    let id = tenant();
    assert!(cache.resolve(&admin, id).await.is_none());
    let turn = for_turn(&cache, &admin, id).await;
    assert!(turn.prompt_block.is_none());
    assert!(turn.cleanup.is_none());
    assert_eq!(
        admin.language_calls.load(Ordering::SeqCst),
        1,
        "a failure backs off instead of hammering the console"
    );
}

#[tokio::test]
async fn a_failed_refresh_serves_the_last_good_policy() {
    let admin = CountingAdmin::serving(None);
    admin.serve_language_policy(Some(active("en-GB")));
    let cache =
        LanguagePolicyCache::with_timings(Duration::from_millis(50), Duration::from_secs(60));
    let id = tenant();
    cache.resolve(&admin, id).await.expect("initial load");
    admin.serve_language_policy(None);
    tokio::time::sleep(Duration::from_millis(120)).await;
    let fallback = cache.resolve(&admin, id).await.expect("last good");
    assert_eq!(fallback.language, "en-GB");
    let again = cache
        .resolve(&admin, id)
        .await
        .expect("last good during backoff");
    assert_eq!(again.language, "en-GB");
    assert_eq!(admin.language_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_refresh_after_expiry_picks_up_the_new_policy() {
    let admin = CountingAdmin::serving(None);
    admin.serve_language_policy(Some(active("en-US")));
    let cache =
        LanguagePolicyCache::with_timings(Duration::from_millis(50), Duration::from_millis(10));
    let id = tenant();
    cache.resolve(&admin, id).await.expect("first");
    admin.serve_language_policy(Some(active("en-NZ")));
    tokio::time::sleep(Duration::from_millis(120)).await;
    let refreshed = cache.resolve(&admin, id).await.expect("refreshed");
    assert_eq!(refreshed.language, "en-NZ");
}

#[test]
fn a_disabled_policy_produces_no_block_and_no_cleanup() {
    let turn = TurnLanguagePolicy::from_policy(&LanguagePolicyManaged {
        enabled: false,
        ..active("en-AU")
    });
    assert!(turn.prompt_block.is_none());
    assert!(turn.cleanup.is_none());
    let enabled = TurnLanguagePolicy::from_policy(&active("en-AU"));
    assert!(enabled.prompt_block.is_some());
    assert!(enabled.cleanup.is_some());
}
