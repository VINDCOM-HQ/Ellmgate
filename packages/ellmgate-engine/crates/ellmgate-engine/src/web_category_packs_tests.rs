use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::*;

pub(crate) const TINY_PACK: &[u8] =
    include_bytes!("../../../../web-category-pack/tests/fixtures/tiny.pack");
pub(crate) const THREAT_FEED_PACK: &[u8] =
    include_bytes!("../../../../web-category-pack/tests/fixtures/threat-feed.pack");

fn pack_cache_guard() -> std::sync::MutexGuard<'static, ()> {
    static PACK_CACHE: Mutex<()> = Mutex::new(());
    PACK_CACHE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let mut nonce = [0u8; 6];
        let _ = getrandom::getrandom(&mut nonce);
        let path = std::env::temp_dir().join(format!(
            "ellmgate-packs-{tag}-{}-{}",
            std::process::id(),
            hex::encode(nonce)
        ));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Console {
    base_url: String,
    requests: Arc<Mutex<Vec<String>>>,
}

fn console(routes: Vec<(String, u16, Vec<u8>)>) -> Console {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind console");
    let base_url = format!("http://{}", listener.local_addr().expect("console address"));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&requests);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut head = Vec::new();
            let mut byte = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                match stream.read(&mut byte) {
                    Ok(1) => head.push(byte[0]),
                    _ => break,
                }
            }
            let text = String::from_utf8_lossy(&head).to_string();
            let line = text.lines().next().unwrap_or_default().to_string();
            let authorised = text
                .lines()
                .any(|header| header.eq_ignore_ascii_case("authorization: Bearer agent-token"));
            if let Ok(mut log) = seen.lock() {
                log.push(line.clone());
            }
            let path = line
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_string();
            let (status, body) = match routes.iter().find(|(route, _, _)| *route == path) {
                Some((_, status, body)) if authorised => (*status, body.clone()),
                Some(_) => (401, Vec::new()),
                None => (404, Vec::new()),
            };
            let reply = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
            let _ = stream.write_all(&body);
        }
    });
    Console { base_url, requests }
}

fn source(console: &Console) -> Source {
    Source {
        base_url: console.base_url.clone(),
        bearer: "agent-token".to_string(),
    }
}

fn route(sha: &str) -> String {
    format!("/api/v1/device/web-category-packs/{sha}")
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(future)
}

fn category_policy(sha: &str) -> Value {
    json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": [],
        "allowedDomains": [],
        "blockedCategories": ["adult", "piracy", "torrents"],
        "categoryPack": { "version": "2026.09.28-1", "sha256": sha },
        "threatFeedPack": null
    })
}

#[test]
fn pack_needs_follow_enabled_categories_and_declared_feeds() {
    let _pack_cache = pack_cache_guard();
    let sha = sha256_hex(TINY_PACK);
    let needs = pack_needs(&category_policy(&sha));
    assert_eq!(needs.categories, Some(Some(sha.clone())));
    assert_eq!(needs.threat_feed, None);
    assert_eq!(
        enabled_categories(&category_policy(&sha)),
        vec!["adult", "piracy"]
    );
    let no_pack = json!({ "enabled": true, "blockedCategories": ["adult"], "categoryPack": null });
    assert_eq!(pack_needs(&no_pack).categories, Some(None));
    let bad_digest = json!({ "enabled": true, "blockedCategories": ["adult"], "categoryPack": { "sha256": "../../etc/passwd" } });
    assert_eq!(pack_needs(&bad_digest).categories, Some(None));
    let feed = json!({ "enabled": true, "threatFeedPack": { "sha256": sha, "entryCount": 3, "updatedAt": "2026-09-28T00:00:00Z" } });
    assert_eq!(pack_needs(&feed).threat_feed, Some(Some(sha.clone())));
    assert_eq!(pack_needs(&feed).categories, None);
    let disabled = json!({ "enabled": false, "blockedCategories": ["adult"], "categoryPack": { "sha256": sha } });
    assert_eq!(pack_needs(&disabled).categories, None);
}

#[test]
fn a_stored_pack_is_verified_private_and_reloaded_from_the_cache() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("store");
    let sha = sha256_hex(TINY_PACK);
    let stored = store(&dir.0, &sha, TINY_PACK).expect("store pack");
    assert_eq!(
        stored.path,
        dir.0.join("web-categories").join(format!("{sha}.pack"))
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&stored.path)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    let leftovers: Vec<String> = std::fs::read_dir(pack_dir(&dir.0))
        .expect("pack dir")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(leftovers, vec![format!("{sha}.pack")]);
    let cached = load_cached(&dir.0, &sha).expect("cached pack");
    assert_eq!(cached.pack.entry_count(), stored.pack.entry_count());
}

#[test]
fn bytes_that_do_not_match_their_digest_are_never_stored() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("mismatch");
    let wrong = sha256_hex(b"other");
    assert!(store(&dir.0, &wrong, TINY_PACK).is_err());
    let garbage_sha = sha256_hex(b"not a pack");
    assert!(store(&dir.0, &garbage_sha, b"not a pack").is_err());
    assert!(!pack_path(&dir.0, &wrong).exists());
    assert!(!pack_path(&dir.0, &garbage_sha).exists());
}

#[test]
fn a_tampered_cache_file_is_discarded() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("tamper");
    let bytes = [TINY_PACK, b"x"].concat();
    let sha = sha256_hex(&bytes);
    std::fs::create_dir_all(pack_dir(&dir.0)).expect("pack dir");
    std::fs::write(pack_path(&dir.0, &sha), TINY_PACK).expect("write tampered");
    assert!(load_cached(&dir.0, &sha).is_none());
    assert!(!pack_path(&dir.0, &sha).exists());
}

#[test]
fn packs_download_by_hash_with_the_agent_credentials() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("download");
    let sha = sha256_hex(TINY_PACK);
    let console = console(vec![(route(&sha), 200, TINY_PACK.to_vec())]);
    let client = reqwest::Client::new();
    let verified =
        run(fetch_and_store(&client, &source(&console), &dir.0, &sha)).expect("download pack");
    assert_eq!(verified.sha256, sha);
    assert!(verified.path.is_file());
    let unauthorised = Source {
        bearer: "wrong".to_string(),
        ..source(&console)
    };
    let other = TempDir::new("download-denied");
    assert!(run(fetch_and_store(&client, &unauthorised, &other.0, &sha)).is_err());
    assert!(
        console
            .requests
            .lock()
            .map(|log| log
                .iter()
                .all(|line| line.starts_with(&format!("GET {}", route(&sha)))))
            .unwrap_or(false)
    );
}

#[test]
fn a_console_that_serves_the_wrong_bytes_is_refused() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("wrong-bytes");
    let sha = sha256_hex(TINY_PACK);
    let console = console(vec![(route(&sha), 200, THREAT_FEED_PACK.to_vec())]);
    let error = run(fetch_and_store(
        &reqwest::Client::new(),
        &source(&console),
        &dir.0,
        &sha,
    ))
    .err()
    .unwrap_or_default();
    assert!(error.contains("SHA-256"), "{error}");
    assert!(!pack_path(&dir.0, &sha).exists());
}

#[test]
fn plain_http_to_a_remote_console_is_refused() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("plain-http");
    let remote = Source {
        base_url: "http://console.example".to_string(),
        bearer: "agent-token".to_string(),
    };
    let error = run(fetch_and_store(
        &reqwest::Client::new(),
        &remote,
        &dir.0,
        &sha256_hex(TINY_PACK),
    ))
    .err()
    .unwrap_or_default();
    assert!(error.contains("HTTPS"), "{error}");
}

#[test]
fn sync_fetches_the_declared_packs_and_prunes_superseded_ones() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("sync");
    let old_sha = sha256_hex(THREAT_FEED_PACK);
    store(&dir.0, &old_sha, THREAT_FEED_PACK).expect("store old pack");
    let sha = sha256_hex(TINY_PACK);
    let console = console(vec![(route(&sha), 200, TINY_PACK.to_vec())]);
    let policy = category_policy(&sha);
    run(sync(
        &reqwest::Client::new(),
        &source(&console),
        &dir.0,
        Some(&policy),
    ))
    .expect("sync");
    assert!(pack_path(&dir.0, &sha).is_file());
    assert!(!pack_path(&dir.0, &old_sha).exists());
}

#[test]
fn offline_the_last_good_pack_is_kept_and_used_while_it_matches_the_policy() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("offline");
    let sha = sha256_hex(TINY_PACK);
    store(&dir.0, &sha, TINY_PACK).expect("store pack");
    let offline = Source {
        base_url: "http://127.0.0.1:9".to_string(),
        bearer: "agent-token".to_string(),
    };
    let next_sha = sha256_hex(b"a newer pack the device has not downloaded");
    let newer = category_policy(&next_sha);
    assert!(
        run(sync(
            &reqwest::Client::new(),
            &offline,
            &dir.0,
            Some(&newer)
        ))
        .is_err()
    );
    assert!(pack_path(&dir.0, &sha).is_file());
    let current = resolve_in(Some(&dir.0), &category_policy(&sha), false);
    assert!(matches!(current.categories, PackState::Ready(_)));
    let moved_on = resolve_in(Some(&dir.0), &newer, false);
    assert!(moved_on.categories.is_previous());
    assert_eq!(
        moved_on
            .categories
            .ready()
            .map(|verified| verified.sha256.clone()),
        Some(sha.clone())
    );
    let undeclared = resolve_in(
        Some(&dir.0),
        &json!({ "enabled": true, "blockedCategories": ["adult"], "categoryPack": null }),
        false,
    );
    assert!(undeclared.categories.is_previous());
    let nothing = resolve_in(Some(&dir.0), &json!({ "enabled": true }), false);
    assert!(matches!(nothing.categories, PackState::NotNeeded));
    assert!(matches!(nothing.threat_feed, PackState::NotNeeded));
}

fn unique_pack(category: &str) -> Vec<u8> {
    let id = category.as_bytes();
    let mut bytes = b"EGCP".to_vec();
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&0u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.push(u8::try_from(id.len()).expect("short id"));
    bytes.extend_from_slice(id);
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes
}

#[test]
fn sync_forgets_packs_the_policy_no_longer_wants() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("forget");
    let stale = unique_pack("stale-sync-pack");
    let stale_sha = sha256_hex(&stale);
    store(&dir.0, &stale_sha, &stale).expect("store stale pack");
    let sha = sha256_hex(TINY_PACK);
    let console = console(vec![(route(&sha), 200, TINY_PACK.to_vec())]);
    run(sync(
        &reqwest::Client::new(),
        &source(&console),
        &dir.0,
        Some(&category_policy(&sha)),
    ))
    .expect("sync");
    assert!(!is_remembered(&stale_sha));
    assert!(!pack_path(&dir.0, &stale_sha).exists());
}

#[test]
fn an_offline_sync_still_forgets_packs_the_policy_no_longer_wants() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("forget-offline");
    let stale = unique_pack("stale-offline-pack");
    let stale_sha = sha256_hex(&stale);
    store(&dir.0, &stale_sha, &stale).expect("store stale pack");
    let offline = Source {
        base_url: "http://127.0.0.1:9".to_string(),
        bearer: "agent-token".to_string(),
    };
    let wanted = category_policy(&sha256_hex(b"a pack this device has not downloaded"));
    assert!(
        run(sync(
            &reqwest::Client::new(),
            &offline,
            &dir.0,
            Some(&wanted)
        ))
        .is_err()
    );
    assert!(!is_remembered(&stale_sha));
}

#[test]
fn a_pack_the_proxy_rejects_is_evicted_so_it_is_downloaded_again() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("proxy-reject");
    let pack = unique_pack("proxy-rejected-pack");
    let sha = sha256_hex(&pack);
    let feed = unique_pack("proxy-kept-feed");
    let feed_sha = sha256_hex(&feed);
    store(&dir.0, &sha, &pack).expect("store pack");
    store(&dir.0, &feed_sha, &feed).expect("store feed");
    let policy = json!({
        "enabled": true,
        "categoryPackPath": pack_path(&dir.0, &sha),
        "categoryPackSha256": sha,
        "threatFeedPackPath": pack_path(&dir.0, &feed_sha),
        "threatFeedPackSha256": feed_sha,
    });
    evict_rejected_by_proxy_in(Some(&dir.0), &policy, NetproxyPack::CategoryPack);
    assert!(!pack_path(&dir.0, &sha).exists());
    assert!(!is_remembered(&sha));
    assert!(pack_path(&dir.0, &feed_sha).is_file());
    evict_rejected_by_proxy_in(Some(&dir.0), &policy, NetproxyPack::ThreatFeedPack);
    assert!(!pack_path(&dir.0, &feed_sha).exists());
    assert!(!is_remembered(&feed_sha));
}

#[test]
fn without_a_previously_verified_pack_a_missing_pack_is_unavailable() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("no-previous");
    let sha = sha256_hex(TINY_PACK);
    store(&dir.0, &sha, TINY_PACK).expect("store pack");
    let newer = category_policy(&sha256_hex(b"a pack this device never verified in use"));
    assert!(
        resolve_in(Some(&dir.0), &newer, false)
            .categories
            .is_unavailable()
    );
}

fn feed_policy(sha: &str) -> Value {
    json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": [],
        "allowedDomains": [],
        "threatFeedPack": { "sha256": sha, "entryCount": 3, "updatedAt": "2026-09-29T00:00:00Z" }
    })
}

#[test]
fn an_offline_engine_keeps_enforcing_with_the_previous_pack_of_the_same_kind() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("previous-kind");
    let category = unique_pack("previous-kind-category");
    let category_sha = sha256_hex(&category);
    let feed = unique_pack("previous-kind-feed");
    let feed_sha = sha256_hex(&feed);
    store(&dir.0, &category_sha, &category).expect("store category pack");
    store(&dir.0, &feed_sha, &feed).expect("store feed pack");
    assert!(matches!(
        resolve_in(Some(&dir.0), &category_policy(&category_sha), false).categories,
        PackState::Ready(_)
    ));
    assert!(matches!(
        resolve_in(Some(&dir.0), &feed_policy(&feed_sha), false).threat_feed,
        PackState::Ready(_)
    ));
    let newer_feed = sha256_hex(b"a newer threat feed this device has not downloaded");
    let resolved = resolve_in(Some(&dir.0), &feed_policy(&newer_feed), false);
    assert!(resolved.threat_feed.is_previous());
    assert_eq!(
        resolved
            .threat_feed
            .ready()
            .map(|verified| verified.sha256.clone()),
        Some(feed_sha.clone())
    );
    let newer_categories = sha256_hex(b"a newer category pack this device has not downloaded");
    let resolved = resolve_in(Some(&dir.0), &category_policy(&newer_categories), false);
    assert_eq!(
        resolved
            .categories
            .ready()
            .map(|verified| verified.sha256.clone()),
        Some(category_sha)
    );
}

#[test]
fn sync_keeps_one_prior_pack_per_kind_and_prunes_older_ones() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("keep-prior");
    let packs: Vec<Vec<u8>> = ["prior-one", "prior-two", "prior-three"]
        .into_iter()
        .map(unique_pack)
        .collect();
    let hashes: Vec<String> = packs.iter().map(|bytes| sha256_hex(bytes)).collect();
    let console = console(
        hashes
            .iter()
            .zip(&packs)
            .map(|(sha, bytes)| (route(sha), 200, bytes.clone()))
            .collect(),
    );
    let client = reqwest::Client::new();
    for sha in &hashes[..2] {
        run(sync(
            &client,
            &source(&console),
            &dir.0,
            Some(&category_policy(sha)),
        ))
        .expect("sync");
    }
    assert!(pack_path(&dir.0, &hashes[0]).is_file());
    assert!(pack_path(&dir.0, &hashes[1]).is_file());
    assert_eq!(
        read_state(&dir.0, PackKind::Categories),
        KindState {
            current: Some(hashes[1].clone()),
            previous: Some(hashes[0].clone()),
        }
    );
    run(sync(
        &client,
        &source(&console),
        &dir.0,
        Some(&category_policy(&hashes[2])),
    ))
    .expect("sync");
    assert!(!pack_path(&dir.0, &hashes[0]).exists());
    assert!(pack_path(&dir.0, &hashes[1]).is_file());
    assert!(pack_path(&dir.0, &hashes[2]).is_file());
    assert!(state_path(&dir.0, PackKind::Categories).is_file());
}

#[test]
fn a_failed_sync_after_a_version_bump_prunes_nothing_and_falls_back() {
    let _pack_cache = pack_cache_guard();
    let dir = TempDir::new("bump-offline");
    let sha = sha256_hex(TINY_PACK);
    let console = console(vec![(route(&sha), 200, TINY_PACK.to_vec())]);
    let client = reqwest::Client::new();
    run(sync(
        &client,
        &source(&console),
        &dir.0,
        Some(&category_policy(&sha)),
    ))
    .expect("sync");
    let offline = Source {
        base_url: "http://127.0.0.1:9".to_string(),
        bearer: "agent-token".to_string(),
    };
    let bumped = category_policy(&sha256_hex(b"the next monthly pack"));
    assert!(run(sync(&client, &offline, &dir.0, Some(&bumped))).is_err());
    assert!(pack_path(&dir.0, &sha).is_file());
    assert!(is_remembered(&sha));
    let resolved = resolve_in(Some(&dir.0), &bumped, false);
    assert!(resolved.categories.is_previous());
}
