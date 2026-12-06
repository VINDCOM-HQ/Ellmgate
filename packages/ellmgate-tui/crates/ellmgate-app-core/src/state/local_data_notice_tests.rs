use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::recovery_notice::{RecoveredStore, RecoveryNoticeReason};

use super::super::AppEvent;
use super::*;

const TEXT: &str =
    "Local data on this device could not be opened and was set aside; sign in or enrol again.";

fn notice(store: RecoveredStore, at_millis: u64) -> RecoveryNotice {
    RecoveryNotice {
        store,
        reason: RecoveryNoticeReason::KeyMissing,
        recovered_at: Timestamp::from_millis(at_millis),
        message: String::from(TEXT),
    }
}

#[test]
fn one_claimed_batch_is_shown_once_as_a_notification_and_a_toast() {
    let mut app = AppState::new();
    let batch = vec![
        notice(RecoveredStore::Sessions, 1_795_000_000_000),
        notice(RecoveredStore::ConfigTrust, 1_795_000_000_000),
    ];
    app.show_local_data_notice(&batch);
    app.show_local_data_notice(&batch);
    assert_eq!(app.unread_notifications(), 1);
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(TEXT)
    );
}

#[test]
fn a_notice_claimed_later_in_the_same_run_is_shown_too() {
    let mut app = AppState::new();
    assert!(
        app.apply(AppEvent::LocalDataNotice(vec![notice(
            RecoveredStore::Sessions,
            1_795_000_000_000
        )]))
        .is_none()
    );
    assert!(
        app.apply(AppEvent::LocalDataNotice(vec![notice(
            RecoveredStore::ConfigTrust,
            1_795_000_360_000
        )]))
        .is_none()
    );
    assert_eq!(app.unread_notifications(), 2);
}

#[test]
fn an_empty_claim_shows_nothing() {
    let mut app = AppState::new();
    app.show_local_data_notice(&[]);
    assert_eq!(app.unread_notifications(), 0);
    assert!(app.toast.is_none());
}
