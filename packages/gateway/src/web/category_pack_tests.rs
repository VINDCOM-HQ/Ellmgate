use std::sync::atomic::Ordering;

use super::*;
use crate::web::test_admin::CountingAdmin;

const TINY_PACK: &[u8] = include_bytes!("../../../web-category-pack/tests/fixtures/tiny.pack");
const THREAT_FEED_PACK: &[u8] =
    include_bytes!("../../../web-category-pack/tests/fixtures/threat-feed.pack");

struct ScratchDir(PathBuf);

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn scratch_dir() -> ScratchDir {
    let dir = std::env::temp_dir().join(format!("ellmgate-pack-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    ScratchDir(dir)
}

fn manifest(format: u16, sha256: &str, entry_count: usize) -> String {
    serde_json::json!({
        "format": format,
        "version": "2026.09.28-test",
        "createdAt": "2026-09-28T00:00:00Z",
        "sha256": sha256,
        "entryCount": entry_count,
        "categories": [],
        "sources": [],
    })
    .to_string()
}

fn tiny_entry_count() -> usize {
    Pack::from_bytes(TINY_PACK).unwrap().entry_count()
}

fn write_pack(dir: &Path, bytes: &[u8], manifest_text: &str) {
    std::fs::write(dir.join(PACK_FILE), bytes).unwrap();
    std::fs::write(dir.join(MANIFEST_FILE), manifest_text).unwrap();
}

fn feed_reference(sha256: &str) -> ThreatFeedPackRef {
    ThreatFeedPackRef {
        sha256: sha256.to_string(),
        entry_count: 5,
        updated_at: Some(String::from("2026-09-28T00:00:00Z")),
    }
}

#[test]
fn a_pack_matching_its_manifest_loads() {
    let dir = scratch_dir();
    write_pack(
        &dir.0,
        TINY_PACK,
        &manifest(1, &sha256_hex(TINY_PACK), tiny_entry_count()),
    );
    let loaded = load_base_pack(&dir.0).unwrap();
    assert_eq!(loaded.version, "2026.09.28-test");
    assert_eq!(loaded.sha256, sha256_hex(TINY_PACK));
    assert_eq!(loaded.pack.lookup_ids("adult-fixture.test"), ["adult"]);
}

#[test]
fn the_committed_repository_pack_loads() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web-categories/pack");
    let loaded = load_base_pack(&dir).unwrap();
    assert!(loaded.pack.entry_count() > 1000);
    assert!(is_sha256_hex(&loaded.sha256));
}

#[test]
fn a_missing_directory_is_reported_as_unreadable() {
    let dir = scratch_dir();
    assert_eq!(
        load_base_pack(&dir.0.join("absent")).unwrap_err(),
        PackLoadError::Unreadable(MANIFEST_FILE)
    );
    std::fs::write(
        dir.0.join(MANIFEST_FILE),
        manifest(1, &sha256_hex(TINY_PACK), 1),
    )
    .unwrap();
    assert_eq!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::Unreadable(PACK_FILE)
    );
}

#[test]
fn a_pack_that_does_not_match_the_manifest_hash_is_rejected() {
    let dir = scratch_dir();
    let mut tampered = TINY_PACK.to_vec();
    let last = tampered.len() - 2;
    tampered[last] ^= 1;
    write_pack(
        &dir.0,
        &tampered,
        &manifest(1, &sha256_hex(TINY_PACK), tiny_entry_count()),
    );
    assert_eq!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::ChecksumMismatch
    );
}

#[test]
fn a_corrupt_pack_with_a_matching_hash_is_rejected() {
    let dir = scratch_dir();
    let corrupt = b"NOPE-not-a-pack".to_vec();
    write_pack(&dir.0, &corrupt, &manifest(1, &sha256_hex(&corrupt), 0));
    assert!(matches!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::Corrupt(_)
    ));
}

#[test]
fn manifest_format_and_entry_count_must_agree() {
    let dir = scratch_dir();
    write_pack(
        &dir.0,
        TINY_PACK,
        &manifest(2, &sha256_hex(TINY_PACK), tiny_entry_count()),
    );
    assert_eq!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::UnsupportedFormat(2)
    );
    write_pack(
        &dir.0,
        TINY_PACK,
        &manifest(1, &sha256_hex(TINY_PACK), tiny_entry_count() + 1),
    );
    assert_eq!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::EntryCountMismatch
    );
    std::fs::write(dir.0.join(MANIFEST_FILE), "{not json").unwrap();
    assert_eq!(
        load_base_pack(&dir.0).unwrap_err(),
        PackLoadError::InvalidManifest
    );
}

#[test]
fn the_pack_directory_is_only_an_optional_override() {
    assert_eq!(pack_dir(None), None);
    assert_eq!(pack_dir(Some("  ")), None);
    assert_eq!(
        pack_dir(Some("../web-categories/pack")),
        Some(PathBuf::from("../web-categories/pack"))
    );
}

#[test]
fn the_gateway_build_carries_a_verified_category_pack() {
    let bundled = bundled_base_pack().unwrap();
    assert!(bundled.pack.entry_count() > 0);
    assert!(is_sha256_hex(&bundled.sha256));
    let committed_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web-categories/pack");
    let committed = load_base_pack(&committed_dir).unwrap();
    assert_eq!(bundled.sha256, committed.sha256);
    assert_eq!(bundled.version, committed.version);
}

#[test]
fn no_override_loads_the_bundled_pack_and_a_bad_override_fails_closed() {
    assert!(CategoryPacks::from_override(None).base().is_ok());
    let dir = scratch_dir();
    assert!(CategoryPacks::from_override(Some(&dir.0)).base().is_err());
}

#[test]
fn a_failed_load_leaves_the_packs_unavailable() {
    let dir = scratch_dir();
    let packs = CategoryPacks::from_dir(&dir.0);
    assert!(packs.base().is_err());
    assert!(CategoryPacks::unavailable().base().is_err());
    assert!(!packs.safety_net().is_empty());
}

#[tokio::test]
async fn threat_feeds_are_fetched_verified_and_cached_by_hash() {
    let sha256 = sha256_hex(THREAT_FEED_PACK);
    let admin = CountingAdmin::serving(None).with_pack(&sha256, THREAT_FEED_PACK);
    let packs = CategoryPacks::unavailable();
    let first = packs
        .threat_feed(&admin, &feed_reference(&sha256))
        .await
        .unwrap();
    let second = packs
        .threat_feed(&admin, &feed_reference(&sha256.to_ascii_uppercase()))
        .await
        .unwrap();
    assert!(Arc::ptr_eq(&first, &second));
    assert!(!first.lookup("cdn.evil-feed.test").is_empty());
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_threat_feed_whose_bytes_do_not_match_the_hash_is_refused() {
    let claimed = sha256_hex(TINY_PACK);
    let admin = CountingAdmin::serving(None).with_pack(&claimed, THREAT_FEED_PACK);
    let packs = CategoryPacks::unavailable();
    let error = packs
        .threat_feed(&admin, &feed_reference(&claimed))
        .await
        .unwrap_err();
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code(), "web_search_unavailable");
    assert_eq!(error.reason(), Some("threat_feed_unavailable"));
}

#[tokio::test]
async fn an_unreachable_threat_feed_fails_closed_and_is_retried_after_a_short_pause() {
    let sha256 = sha256_hex(THREAT_FEED_PACK);
    let admin = CountingAdmin::serving(None);
    let packs =
        CategoryPacks::unavailable().with_failure_ttl(std::time::Duration::from_millis(100));
    for _ in 0..3 {
        assert!(
            packs
                .threat_feed(&admin, &feed_reference(&sha256))
                .await
                .is_err()
        );
    }
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 1);
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    assert!(
        packs
            .threat_feed(&admin, &feed_reference(&sha256))
            .await
            .is_err()
    );
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn by_default_a_failed_load_is_remembered_for_ten_seconds_before_it_is_retried() {
    let sha256 = sha256_hex(THREAT_FEED_PACK);
    let admin = CountingAdmin::serving(None);
    let packs = CategoryPacks::unavailable();
    assert!(
        packs
            .threat_feed(&admin, &feed_reference(&sha256))
            .await
            .is_err()
    );
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(
        packs
            .threat_feed(&admin, &feed_reference(&sha256))
            .await
            .is_err()
    );
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        packs.failed_threat_feeds.policy().time_to_live(),
        Some(std::time::Duration::from_secs(10))
    );
}

#[tokio::test]
async fn a_malformed_threat_feed_reference_never_reaches_the_console() {
    let admin = CountingAdmin::serving(None);
    let packs = CategoryPacks::unavailable();
    for reference in ["../../etc/passwd", "abc", &"g".repeat(64)] {
        assert!(
            packs
                .threat_feed(&admin, &feed_reference(reference))
                .await
                .is_err()
        );
    }
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 0);
}

#[test]
fn only_lowercase_sha256_hex_is_accepted() {
    assert!(is_sha256_hex(&"a".repeat(64)));
    assert!(!is_sha256_hex(&"A".repeat(64)));
    assert!(!is_sha256_hex(&"a".repeat(63)));
}
