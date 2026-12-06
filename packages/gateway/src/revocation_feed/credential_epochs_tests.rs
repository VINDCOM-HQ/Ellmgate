use serde_json::{Value, json};

use super::{CredentialEpochState, Presented, admit};
use crate::error::{GatewayError, TokenRejection};
use crate::revocation_feed::model::{RevokedEntry, test_uuid};
use crate::revocation_feed::store::{MAX_ENTRIES, RETENTION_SECONDS, RevocationStore};

const NOW: u64 = 1_800_000_000;
const CHANGED: i64 = 1_800_000_000 - 600;
const ALICE: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
const BOB: &str = "c4a6e2f1-8b3d-4a57-9e60-1f2d3c4b5a69";
const CONTRACT: &str =
    include_str!("../../../platform-core/test/fixtures/auth/credential-version.json");

fn credential(user: &str, version: u64, valid_after: Option<i64>, changed_at: i64) -> RevokedEntry {
    RevokedEntry::UserCredentials {
        user_id: test_uuid(user),
        credential_version: version,
        tokens_valid_after: valid_after,
        revoked_at: changed_at,
    }
}

fn console_change(user: &str, version: u64) -> RevokedEntry {
    credential(user, version, None, CHANGED)
}

fn idp_epoch(user: &str, valid_after: i64) -> RevokedEntry {
    credential(user, 1, Some(valid_after), CHANGED)
}

fn store_with(entries: &[RevokedEntry]) -> RevocationStore {
    let store = RevocationStore::new();
    store.apply(entries, NOW);
    store
}

fn console(version: Option<u64>) -> Presented {
    Presented::Console {
        version,
        issued_at: Some(i64::try_from(NOW).unwrap_or(i64::MAX)),
    }
}

fn console_issued(version: Option<u64>, issued_at: Option<i64>) -> Presented {
    Presented::Console { version, issued_at }
}

fn idp(issued_at: Option<i64>) -> Presented {
    Presented::IssuedAt { issued_at }
}

fn refused(store: &RevocationStore, user: &str, presented: Presented) -> bool {
    store.credentials_refused(test_uuid(user), presented, NOW)
}

fn contract() -> Value {
    serde_json::from_str(CONTRACT).unwrap_or_default()
}

fn vectors(name: &str) -> Vec<Value> {
    contract()[name].as_array().cloned().unwrap_or_default()
}

fn claims_with(cv: &Value) -> gateway_core::auth::EllmgateClaims {
    let mut claims = json!({ "sub": "alice", "exp": 4_102_444_800_i64 });
    if !cv.is_null() {
        claims[gateway_core::auth::CREDENTIAL_VERSION_CLAIM] = cv.clone();
    }
    serde_json::from_value(claims).unwrap_or_else(|error| panic!("claims: {error}"))
}

#[test]
fn a_console_token_with_an_older_credential_version_is_refused() {
    let store = store_with(&[console_change(ALICE, 4)]);
    assert!(refused(&store, ALICE, console(Some(3))));
    assert!(refused(&store, ALICE, console(Some(0))));
}

#[test]
fn a_console_token_carrying_the_current_credential_version_is_accepted() {
    let store = store_with(&[console_change(ALICE, 4)]);
    assert!(!refused(&store, ALICE, console(Some(4))));
}

#[test]
fn a_console_token_newer_than_the_gateway_has_seen_is_accepted_because_the_feed_may_lag() {
    let store = store_with(&[console_change(ALICE, 4)]);
    assert!(!refused(&store, ALICE, console(Some(5))));
}

#[test]
fn a_console_token_with_a_malformed_version_is_refused_once_a_version_is_known() {
    let store = store_with(&[console_change(ALICE, 4)]);
    assert!(refused(&store, ALICE, console(None)));
    assert!(!refused(&store, BOB, console(None)));
}

#[test]
fn an_identity_provider_token_issued_before_the_epoch_second_is_refused() {
    let store = store_with(&[idp_epoch(ALICE, CHANGED + 1)]);
    assert!(refused(&store, ALICE, idp(Some(CHANGED))));
    assert!(refused(&store, ALICE, idp(Some(CHANGED - 3000))));
    assert!(!refused(&store, ALICE, idp(Some(CHANGED + 1))));
}

#[test]
fn an_identity_provider_token_without_an_issue_time_is_refused_only_with_an_epoch() {
    let store = store_with(&[idp_epoch(ALICE, CHANGED)]);
    assert!(refused(&store, ALICE, idp(None)));
    assert!(!refused(&store, BOB, idp(None)));
}

#[test]
fn each_token_kind_is_judged_only_by_its_own_value() {
    let store = store_with(&[console_change(ALICE, 2), idp_epoch(BOB, CHANGED)]);
    assert!(!refused(&store, ALICE, idp(Some(CHANGED - 1))));
    assert!(!refused(&store, BOB, console(Some(1))));
}

#[test]
fn other_users_are_unaffected() {
    let store = store_with(&[credential(ALICE, 3, Some(CHANGED), CHANGED)]);
    assert!(!refused(&store, BOB, console(Some(0))));
    assert!(!refused(&store, BOB, console(None)));
    assert!(!refused(&store, BOB, idp(Some(CHANGED - 1))));
}

#[test]
fn newer_values_replace_older_ones_and_never_move_back() {
    let store = store_with(&[
        credential(ALICE, 3, Some(CHANGED), CHANGED),
        credential(ALICE, 5, Some(CHANGED + 60), CHANGED + 60),
    ]);
    store.apply(&[credential(ALICE, 4, Some(CHANGED), CHANGED + 90)], NOW);
    assert!(refused(&store, ALICE, console(Some(4))));
    assert!(!refused(&store, ALICE, console(Some(5))));
    assert!(refused(&store, ALICE, idp(Some(CHANGED + 30))));
    assert_eq!(store.credential_epoch_count(), 1);
}

#[test]
fn a_change_older_than_the_retention_window_is_ignored_and_pruned() {
    let old = i64::try_from(NOW).unwrap_or(i64::MAX) - RETENTION_SECONDS - 1;
    let store = store_with(&[credential(ALICE, 9, Some(old), old)]);
    assert!(!refused(&store, ALICE, console(Some(1))));
    assert_eq!(store.credential_epoch_count(), 0);

    let store = store_with(&[console_change(BOB, 2)]);
    let later = u64::try_from(CHANGED + RETENTION_SECONDS + 1).unwrap_or(u64::MAX);
    assert!(!store.credentials_refused(test_uuid(BOB), console(Some(1)), later));
    store.apply(&[], later);
    assert_eq!(store.credential_epoch_count(), 0);
}

#[test]
fn the_map_is_bounded_and_evicts_the_oldest_change_first() {
    let store = RevocationStore::with_credential_epoch_limit(3);
    let users: Vec<String> = (0..4).map(|index| format!("user-{index}")).collect();
    for (offset, user) in users.iter().enumerate() {
        let changed = CHANGED + i64::try_from(offset).unwrap_or(0);
        store.apply(&[credential(user, 2, None, changed)], NOW);
    }
    assert_eq!(store.credential_epoch_count(), 3);
    assert!(!refused(&store, &users[0], console(Some(1))));
    for user in users.iter().skip(1) {
        assert!(refused(&store, user, console(Some(1))), "{user}");
    }
    assert_eq!(store.credential_epoch_evictions(), 1);
}

#[test]
fn a_full_map_drops_an_incoming_change_older_than_every_kept_one() {
    let store = RevocationStore::with_credential_epoch_limit(2);
    store.apply(
        &[
            credential(ALICE, 2, None, CHANGED),
            credential(BOB, 2, None, CHANGED + 10),
        ],
        NOW,
    );
    store.apply(&[credential("late-arrival", 2, None, CHANGED - 100)], NOW);
    assert_eq!(store.credential_epoch_count(), 2);
    assert!(refused(&store, ALICE, console(Some(1))));
    assert!(refused(&store, BOB, console(Some(1))));
    assert!(!refused(&store, "late-arrival", console(Some(1))));
    assert_eq!(store.credential_epoch_evictions(), 0);
}

#[test]
fn a_full_map_prunes_expired_changes_before_evicting_a_live_one() {
    let now = i64::try_from(NOW).unwrap_or(i64::MAX);
    let mut epochs = super::CredentialEpochs::with_limit(2);
    let change = |changed_at| super::CredentialChange {
        version: 2,
        valid_after: None,
        changed_at,
    };
    epochs.insert(test_uuid(ALICE), change(CHANGED), now + 10, now);
    epochs.insert(test_uuid(BOB), change(CHANGED + 10), now + 1_000, now);
    epochs.insert(
        test_uuid("carol"),
        change(CHANGED + 20),
        now + 2_000,
        now + 20,
    );
    assert_eq!(epochs.len(), 2);
    assert_eq!(epochs.evictions(), 0);
    assert!(!epochs.refuses(test_uuid(ALICE), console(Some(1)), now + 20));
    assert!(epochs.refuses(test_uuid(BOB), console(Some(1)), now + 20));
    assert!(epochs.refuses(test_uuid("carol"), console(Some(1)), now + 20));
}

#[test]
fn eviction_follows_the_newest_change_time_of_each_kept_user() {
    let store = RevocationStore::with_credential_epoch_limit(2);
    store.apply(
        &[
            credential(ALICE, 2, None, CHANGED),
            credential(BOB, 2, None, CHANGED + 10),
            credential(ALICE, 3, None, CHANGED + 20),
            credential("carol", 2, None, CHANGED + 30),
        ],
        NOW,
    );
    assert_eq!(store.credential_epoch_count(), 2);
    assert_eq!(store.credential_epoch_evictions(), 1);
    assert!(refused(&store, ALICE, console(Some(2))));
    assert!(!refused(&store, BOB, console(Some(1))));
    assert!(refused(&store, "carol", console(Some(1))));
}

#[test]
fn a_full_map_of_one_hundred_thousand_users_stays_bounded_over_the_retention_window() {
    let store = RevocationStore::new();
    let users = super::MAX_CREDENTIAL_EPOCHS + 10;
    let start = i64::try_from(NOW).unwrap_or(i64::MAX) - 60_000;
    let entries: Vec<RevokedEntry> = (0..users)
        .map(|index| {
            let offset = i64::try_from(index).unwrap_or(i64::MAX);
            RevokedEntry::UserCredentials {
                user_id: uuid::Uuid::from_u128(u128::try_from(index).unwrap_or(0) + 1),
                credential_version: 2,
                tokens_valid_after: None,
                revoked_at: start + offset / 2,
            }
        })
        .collect();
    store.apply(&entries, NOW);
    assert_eq!(store.credential_epoch_count(), super::MAX_CREDENTIAL_EPOCHS);
    assert_eq!(store.credential_epoch_evictions(), 10);
}

#[test]
fn an_update_for_a_kept_user_never_evicts_anyone() {
    let store = RevocationStore::with_credential_epoch_limit(2);
    store.apply(
        &[
            credential(ALICE, 2, None, CHANGED),
            credential(BOB, 2, None, CHANGED + 10),
            credential(ALICE, 3, None, CHANGED + 20),
        ],
        NOW,
    );
    assert_eq!(store.credential_epoch_count(), 2);
    assert_eq!(store.credential_epoch_evictions(), 0);
}

#[test]
fn credential_changes_never_count_towards_the_device_revocation_overflow() {
    let store = store_with(&[console_change(ALICE, 2)]);
    assert_eq!(store.entry_count(), 0);
    let applied = store.apply(&[console_change(BOB, 2)], NOW);
    assert!(!applied.overflowed);
    assert!(store.entry_count() < MAX_ENTRIES);
}

#[test]
fn an_empty_store_admits_every_token_so_missing_data_keeps_the_lifetime_ceiling() {
    let store = RevocationStore::new();
    assert!(!refused(&store, ALICE, console(Some(0))));
    assert!(!refused(&store, ALICE, console(None)));
    assert!(!refused(&store, ALICE, idp(None)));
    assert_eq!(
        store.credential_epoch_state(NOW),
        CredentialEpochState::AwaitingFirstSync
    );
}

#[test]
fn the_state_reports_whether_credentials_are_fresh() {
    let store = RevocationStore::new();
    store.mark_synced(NOW);
    assert_eq!(
        store.credential_epoch_state(NOW),
        CredentialEpochState::Enforced
    );
    assert_eq!(
        store.credential_epoch_state(NOW + 600),
        CredentialEpochState::Stale
    );
}

#[test]
fn every_state_has_a_bounded_label() {
    let labels: Vec<&str> = [
        CredentialEpochState::NotConsumed,
        CredentialEpochState::AwaitingFirstSync,
        CredentialEpochState::Stale,
        CredentialEpochState::Enforced,
    ]
    .into_iter()
    .map(CredentialEpochState::label)
    .collect();
    assert_eq!(
        labels,
        ["not_consumed", "awaiting_first_sync", "stale", "enforced"]
    );
}

#[test]
fn admission_refuses_with_reauthentication_required() {
    let store = store_with(&[console_change(ALICE, 4)]);
    assert!(matches!(
        admit(&store, test_uuid(ALICE), console(Some(3)), NOW),
        Err(GatewayError::TokenRejected(
            TokenRejection::ReauthenticationRequired
        ))
    ));
    assert!(admit(&store, test_uuid(ALICE), console(Some(4)), NOW).is_ok());
    assert!(admit(&store, test_uuid(BOB), console(Some(3)), NOW).is_ok());
}

#[test]
fn refusals_and_the_map_size_are_exported_without_identifiers() {
    let store = store_with(&[console_change(ALICE, 4)]);
    let before = super::metrics::refusal_count();
    let _ = admit(&store, test_uuid(ALICE), console(Some(3)), NOW);
    assert!(super::metrics::refusal_count() > before);
    super::metrics::observe(&store, NOW);
    let rendered = super::metrics::render();
    assert!(rendered.contains("gateway_credential_epoch_refusals_total "));
    assert!(rendered.contains("gateway_credential_epoch_entries "));
    assert!(rendered.contains("gateway_credential_epoch_evictions_total "));
    assert!(rendered.contains("gateway_credential_epochs_enforced "));
    assert!(!rendered.contains(ALICE));
    assert!(!rendered.contains("user_id"));
}

#[test]
fn the_gateway_uses_the_shared_claim_name_and_capability() {
    let contract = contract();
    assert_eq!(
        contract["claim"].as_str(),
        Some(gateway_core::auth::CREDENTIAL_VERSION_CLAIM)
    );
    assert_eq!(contract["feedKind"].as_str(), Some("user_credentials"));
    assert!(contract.get("feedCapability").is_none());
    assert!(
        !crate::gateway_identity::CAPABILITIES
            .split(',')
            .any(|advertised| advertised.starts_with("credential-version"))
    );
}

#[test]
fn console_tokens_follow_the_shared_follower_vectors() {
    let follower = vectors("followerConsoleTokenVectors");
    assert!(!follower.is_empty());
    for vector in follower {
        let store = RevocationStore::new();
        if let Some(known) = vector["known"].as_u64() {
            store.apply(&[console_change(ALICE, known)], NOW);
        }
        let presented = console(claims_with(&vector["cv"]).credential_version());
        assert_eq!(
            refused(&store, ALICE, presented),
            vector["stale"].as_bool().unwrap_or_default(),
            "{}",
            vector["name"]
        );
    }
}

#[test]
fn the_claim_reader_matches_the_shared_console_vectors() {
    for vector in vectors("consoleTokenVectors") {
        let version = claims_with(&vector["cv"]).credential_version();
        let expected = if vector["cv"].is_null() {
            Some(0)
        } else {
            vector["cv"].as_u64()
        };
        assert_eq!(version, expected, "{}", vector["name"]);
        let current = vector["current"].as_u64().unwrap_or_default();
        if current > 0
            && vector["stale"].as_bool() == Some(true)
            && version.is_none_or(|presented| presented < current)
        {
            let store = store_with(&[console_change(ALICE, current)]);
            assert!(
                refused(&store, ALICE, console(version)),
                "{}",
                vector["name"]
            );
        }
    }
}

#[test]
fn identity_provider_tokens_follow_the_shared_vectors() {
    let idp_vectors = vectors("idpTokenVectors");
    assert!(!idp_vectors.is_empty());
    for vector in idp_vectors {
        let store = RevocationStore::new();
        if let Some(epoch) = vector["epochSeconds"].as_i64() {
            store.apply(&[idp_epoch(ALICE, epoch)], NOW);
        }
        assert_eq!(
            refused(&store, ALICE, idp(vector["iat"].as_i64())),
            vector["stale"].as_bool().unwrap_or_default(),
            "{}",
            vector["name"]
        );
    }
}

fn full_store_with_evicted(evicted: &str, changed_at: i64) -> RevocationStore {
    let store = RevocationStore::with_credential_epoch_limit(1);
    store.apply(&[credential(evicted, 2, Some(changed_at), changed_at)], NOW);
    store.apply(&[credential(BOB, 2, None, changed_at + 100)], NOW);
    store
}

#[test]
fn a_full_map_refuses_tokens_of_unknown_users_issued_up_to_the_newest_evicted_change() {
    let store = full_store_with_evicted(ALICE, CHANGED);
    assert_eq!(store.credential_epoch_evictions(), 1);
    assert_eq!(store.credential_epoch_eviction_floor(NOW), Some(CHANGED));
    for user in [ALICE, "carol"] {
        assert!(refused(&store, user, idp(Some(CHANGED - 1))), "{user}");
        assert!(refused(&store, user, idp(Some(CHANGED))), "{user}");
        assert!(refused(&store, user, idp(None)), "{user}");
        assert!(!refused(&store, user, idp(Some(CHANGED + 1))), "{user}");
        assert!(
            refused(&store, user, console_issued(Some(2), Some(CHANGED - 1))),
            "{user}"
        );
        assert!(
            refused(&store, user, console_issued(Some(2), None)),
            "{user}"
        );
        assert!(
            !refused(&store, user, console_issued(Some(0), Some(CHANGED + 1))),
            "{user}"
        );
    }
}

#[test]
fn a_kept_user_is_judged_by_its_own_entry_not_the_floor() {
    let store = full_store_with_evicted(ALICE, CHANGED);
    assert!(!refused(
        &store,
        BOB,
        console_issued(Some(2), Some(CHANGED - 1_000))
    ));
    assert!(refused(&store, BOB, console_issued(Some(1), Some(NOW_I64))));
}

const NOW_I64: i64 = 1_800_000_000;

#[test]
fn a_dropped_incoming_change_raises_the_floor_too() {
    let store = RevocationStore::with_credential_epoch_limit(1);
    store.apply(&[credential(BOB, 2, None, CHANGED)], NOW);
    store.apply(&[credential(ALICE, 2, None, CHANGED - 100)], NOW);
    assert_eq!(store.credential_epoch_evictions(), 0);
    assert_eq!(
        store.credential_epoch_eviction_floor(NOW),
        Some(CHANGED - 100)
    );
    assert!(refused(&store, ALICE, idp(Some(CHANGED - 150))));
    assert!(!refused(&store, ALICE, idp(Some(CHANGED - 99))));
}

#[test]
fn the_floor_rises_to_the_newest_evicted_change_and_never_moves_back() {
    let store = RevocationStore::with_credential_epoch_limit(1);
    store.apply(&[credential("u1", 2, None, CHANGED - 50)], NOW);
    store.apply(&[credential("u2", 2, None, CHANGED)], NOW);
    store.apply(&[credential("u0", 2, None, CHANGED - 200)], NOW);
    assert_eq!(
        store.credential_epoch_eviction_floor(NOW),
        Some(CHANGED - 50)
    );
    store.apply(&[credential("u3", 2, None, CHANGED + 10)], NOW);
    assert_eq!(store.credential_epoch_eviction_floor(NOW), Some(CHANGED));
}

#[test]
fn the_floor_clears_once_it_leaves_the_retention_window() {
    let store = full_store_with_evicted(ALICE, CHANGED);
    let expired = u64::try_from(CHANGED + RETENTION_SECONDS).unwrap_or(u64::MAX);
    assert_eq!(
        store.credential_epoch_eviction_floor(expired - 1),
        Some(CHANGED)
    );
    assert!(store.credentials_refused(test_uuid("carol"), idp(Some(CHANGED - 1)), expired - 1));
    assert_eq!(store.credential_epoch_eviction_floor(expired), None);
    assert!(!store.credentials_refused(test_uuid("carol"), idp(Some(CHANGED - 1)), expired));
    store.apply(&[], expired + 1);
    assert_eq!(store.credential_epoch_eviction_floor(expired + 1), None);
}

#[test]
fn a_map_that_never_overflowed_has_no_floor() {
    let store = store_with(&[console_change(ALICE, 2)]);
    assert_eq!(store.credential_epoch_eviction_floor(NOW), None);
    assert!(!refused(&store, "carol", idp(None)));
    assert!(!refused(&store, "carol", console_issued(None, None)));
}

#[test]
fn the_floor_is_exported_as_a_gauge() {
    let store = full_store_with_evicted(ALICE, CHANGED);
    let floor = store.credential_epoch_eviction_floor(NOW);
    assert_eq!(
        super::metrics::floor_gauge(floor),
        u64::try_from(CHANGED).unwrap_or(0)
    );
    assert_eq!(super::metrics::floor_gauge(None), 0);
    assert_eq!(super::metrics::floor_gauge(Some(-5)), 0);
    super::metrics::observe(&store, NOW);
    assert!(
        super::metrics::render()
            .contains("# TYPE gateway_credential_epoch_eviction_floor_seconds gauge\ngateway_credential_epoch_eviction_floor_seconds ")
    );
}
