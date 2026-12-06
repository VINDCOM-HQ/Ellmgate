use super::{
    FeedHealth, MAX_ENTRIES, RETENTION_SECONDS, RevocationQuery, RevocationStore,
    STALE_AFTER_SECONDS,
};
use crate::revocation_feed::model::RevokedEntry;

const NOW: u64 = 1_800_000_000;
const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
const DEVICE: &str = "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc";
const USER_KEY: &str = "HlHgCcjrhbeyw80VMef51yPwhyRqjiwLdwSLRqo7hSI";

fn query(enrollment: &str, device: &str, user_key: &str) -> RevocationQuery {
    RevocationQuery::for_test(enrollment, device, user_key)
}

#[test]
fn a_new_store_has_never_synced_and_revokes_nothing() {
    let store = RevocationStore::new();
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
    assert!(!store.is_revoked(&query(ENROLLMENT, DEVICE, USER_KEY), NOW));
}

#[test]
fn each_revoked_identifier_matches_on_its_own() {
    let store = RevocationStore::new();
    store.apply(
        &[RevokedEntry::user_key(ENROLLMENT, USER_KEY, NOW - 10)],
        NOW,
    );
    assert!(store.is_revoked(&query("other", "other", USER_KEY), NOW));
    assert!(!store.is_revoked(&query(ENROLLMENT, DEVICE, "other"), NOW));
    store.apply(
        &[RevokedEntry::enrollment(ENROLLMENT, DEVICE, NOW - 10)],
        NOW,
    );
    assert!(store.is_revoked(&query(ENROLLMENT, "other", "other"), NOW));
    assert!(store.is_revoked(&query("other", DEVICE, "other"), NOW));
}

#[test]
fn entries_expire_two_hours_after_revocation_and_older_ones_are_ignored() {
    let store = RevocationStore::new();
    let revoked_at = NOW - 100;
    store.apply(
        &[RevokedEntry::user_key(ENROLLMENT, USER_KEY, revoked_at)],
        NOW,
    );
    let expiry = revoked_at + RETENTION_SECONDS as u64;
    assert!(store.is_revoked(&query("x", "x", USER_KEY), expiry - 1));
    assert!(!store.is_revoked(&query("x", "x", USER_KEY), expiry));
    let ancient = RevocationStore::new();
    assert_eq!(
        ancient
            .apply(
                &[RevokedEntry::user_key(
                    ENROLLMENT,
                    USER_KEY,
                    NOW - RETENTION_SECONDS as u64
                )],
                NOW
            )
            .applied,
        0
    );
    assert_eq!(ancient.entry_count(), 0);
}

#[test]
fn reapplying_overlapping_pages_is_idempotent() {
    let store = RevocationStore::new();
    let page = [
        RevokedEntry::user_key(ENROLLMENT, USER_KEY, NOW - 10),
        RevokedEntry::enrollment(ENROLLMENT, DEVICE, NOW - 5),
    ];
    store.apply(&page, NOW);
    store.apply(&page, NOW);
    assert_eq!(store.entry_count(), 3);
}

#[test]
fn health_turns_stale_after_two_minutes_without_a_successful_poll() {
    let store = RevocationStore::new();
    store.mark_synced(NOW);
    assert_eq!(store.health(NOW + STALE_AFTER_SECONDS), FeedHealth::Fresh);
    assert_eq!(
        store.health(NOW + STALE_AFTER_SECONDS + 1),
        FeedHealth::Stale
    );
    assert!(store.health(NOW + 1000).knows_revocations());
}

#[test]
fn a_store_that_never_synced_knows_no_revocations_until_a_poll_succeeds() {
    let store = RevocationStore::new();
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
    assert!(!store.health(NOW).knows_revocations());
    store.mark_synced(NOW);
    assert_eq!(store.health(NOW), FeedHealth::Fresh);
}

#[test]
fn overflowing_the_entry_cap_makes_revocations_unknown_instead_of_growing_without_bound() {
    let store = RevocationStore::new();
    let entries: Vec<RevokedEntry> = (0..=MAX_ENTRIES)
        .map(|index| RevokedEntry::user_key(ENROLLMENT, &format!("key-{index}"), NOW - 1))
        .collect();
    assert!(store.apply(&entries, NOW).overflowed);
    store.mark_synced(NOW);
    assert_eq!(store.entry_count(), MAX_ENTRIES);
    assert_eq!(store.health(NOW), FeedHealth::Overflowed);
    assert!(!store.health(NOW).knows_revocations());
    store.mark_synced(NOW + 1);
    assert_eq!(store.health(NOW + 1), FeedHealth::Overflowed);
    store.clear_overflow();
    assert_eq!(store.health(NOW + 1), FeedHealth::Fresh);
}

#[test]
fn an_entry_that_adds_several_keys_never_takes_the_set_past_the_cap() {
    let store = RevocationStore::new();
    let entries: Vec<RevokedEntry> = (0..MAX_ENTRIES - 1)
        .map(|index| RevokedEntry::user_key(ENROLLMENT, &format!("key-{index}"), NOW - 1))
        .collect();
    assert!(!store.apply(&entries, NOW).overflowed);
    let with_mak = RevokedEntry::Enrollment {
        enrollment_id: crate::revocation_feed::model::test_uuid("enrollment-x"),
        device_key_thumbprint: [1u8; 32],
        mak_thumbprint: Some([2u8; 32]),
        revoked_at: i64::try_from(NOW).unwrap_or(i64::MAX) - 1,
    };
    let applied = store.apply(&[with_mak], NOW);
    assert!(applied.overflowed);
    assert_eq!(applied.applied, 0);
    assert_eq!(store.entry_count(), MAX_ENTRIES - 1);
    let single = RevokedEntry::user_key(ENROLLMENT, "one-more", NOW - 1);
    assert_eq!(store.apply(std::slice::from_ref(&single), NOW).applied, 1);
    assert_eq!(store.entry_count(), MAX_ENTRIES);
    assert_eq!(store.apply(&[single], NOW).applied, 1);
    assert_eq!(store.entry_count(), MAX_ENTRIES);
}

#[test]
fn expired_entries_are_dropped_once_the_earliest_expiry_has_passed() {
    let store = RevocationStore::new();
    let early = NOW - 7000;
    store.apply(&[RevokedEntry::user_key(ENROLLMENT, USER_KEY, early)], NOW);
    store.apply(
        &[RevokedEntry::enrollment(ENROLLMENT, DEVICE, NOW - 10)],
        NOW,
    );
    assert_eq!(store.entry_count(), 3);
    let first_expiry = early + RETENTION_SECONDS as u64;
    store.apply(&[], first_expiry - 1);
    assert_eq!(store.entry_count(), 3);
    store.apply(&[], first_expiry);
    assert_eq!(store.entry_count(), 2);
    assert!(!store.is_revoked(&query("x", "x", USER_KEY), first_expiry));
    assert!(store.is_revoked(&query(ENROLLMENT, "x", "x"), first_expiry));
}

mod bot {
    use super::super::{BotQuery, BotRefusal, RETENTION_SECONDS, RevocationStore};
    use crate::revocation_feed::model::{RevokedEntry, test_thumbprint, test_uuid};

    const NOW: u64 = 1_800_000_000;
    const AT: i64 = 1_800_000_000;
    const HOST: &str = "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e";
    const USER: &str = "a1b2c3d4-0000-4000-8000-00000000a001";
    const KEY: &str = "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc";

    fn query(epoch: u64) -> BotQuery {
        BotQuery {
            bot_host_id: test_uuid(HOST),
            key: test_thumbprint(KEY),
            user_id: test_uuid(USER),
            epoch,
            issued_at: AT - 60,
        }
    }

    fn epoch(value: u64, at: i64) -> RevokedEntry {
        RevokedEntry::BotEpoch {
            bot_host_id: test_uuid(HOST),
            epoch: value,
            revoked_at: at,
        }
    }

    #[test]
    fn the_newest_epoch_wins_whatever_order_entries_arrive_in() {
        let store = RevocationStore::new();
        store.apply(&[epoch(5, AT), epoch(3, AT + 1)], NOW);
        assert_eq!(
            store.bot_refusal(&query(4), NOW),
            Some(BotRefusal::StaleEpoch)
        );
        assert_eq!(store.bot_refusal(&query(5), NOW), None);
        assert_eq!(store.bot_refusal(&query(6), NOW), None);
    }

    #[test]
    fn host_key_and_user_entries_refuse_and_expire_after_retention() {
        let store = RevocationStore::new();
        store.apply(
            &[RevokedEntry::BotHost {
                bot_host_id: test_uuid(HOST),
                revoked_at: AT,
            }],
            NOW,
        );
        assert_eq!(
            store.bot_refusal(&query(1), NOW),
            Some(BotRefusal::HostRevoked)
        );
        let later = NOW + RETENTION_SECONDS as u64 + 1;
        assert_eq!(store.bot_refusal(&query(1), later), None);
        let keys = RevocationStore::new();
        keys.apply(
            &[RevokedEntry::BotKey {
                bot_host_id: test_uuid(HOST),
                key_thumbprint: test_thumbprint(KEY),
                revoked_at: AT,
            }],
            NOW,
        );
        assert_eq!(
            keys.bot_refusal(&query(1), NOW),
            Some(BotRefusal::KeyRevoked)
        );
        let users = RevocationStore::new();
        users.apply(
            &[RevokedEntry::UserOffboarded {
                user_id: test_uuid(USER),
                revoked_at: AT,
            }],
            NOW,
        );
        assert_eq!(
            users.bot_refusal(&query(1), NOW),
            Some(BotRefusal::UserOffboarded)
        );
    }

    #[test]
    fn bot_entries_count_towards_the_cap_and_repeat_idempotently() {
        let store = RevocationStore::new();
        store.apply(&[epoch(2, AT), epoch(2, AT)], NOW);
        assert_eq!(store.entry_count(), 1);
    }

    #[test]
    fn an_offboarding_refuses_only_tokens_issued_at_or_before_it() {
        let store = RevocationStore::new();
        store.apply(
            &[RevokedEntry::UserOffboarded {
                user_id: test_uuid(USER),
                revoked_at: AT,
            }],
            NOW,
        );
        let at = |issued_at: i64| BotQuery {
            issued_at,
            ..query(1)
        };
        assert_eq!(
            store.bot_refusal(&at(AT - 1), NOW),
            Some(BotRefusal::UserOffboarded)
        );
        assert_eq!(
            store.bot_refusal(&at(AT), NOW),
            Some(BotRefusal::UserOffboarded)
        );
        assert_eq!(store.bot_refusal(&at(AT + 1), NOW + 1), None);
    }

    #[test]
    fn a_later_offboarding_of_the_same_user_moves_the_cut_off_forward() {
        let store = RevocationStore::new();
        let offboard = |revoked_at: i64| RevokedEntry::UserOffboarded {
            user_id: test_uuid(USER),
            revoked_at,
        };
        store.apply(&[offboard(AT + 100), offboard(AT)], NOW);
        let query = BotQuery {
            issued_at: AT + 50,
            ..query(1)
        };
        assert_eq!(
            store.bot_refusal(&query, NOW + 100),
            Some(BotRefusal::UserOffboarded)
        );
    }
}

#[test]
fn the_first_sync_is_remembered_through_staleness() {
    let store = RevocationStore::new();
    assert!(!store.has_synced());
    store.mark_synced(NOW);
    assert!(store.has_synced());
    assert!(store.health(NOW + STALE_AFTER_SECONDS + 1).is_stale());
    assert!(store.has_synced());
}
