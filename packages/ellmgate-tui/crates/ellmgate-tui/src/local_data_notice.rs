use ellmgate_client::Client;
use ellmgate_engine_api::recovery_notice::RecoveryNotice;
use tokio::sync::mpsc::Sender;

use crate::state::AppEvent;

fn event_of(notices: Vec<RecoveryNotice>) -> Option<AppEvent> {
    if notices.is_empty() {
        None
    } else {
        Some(AppEvent::LocalDataNotice(notices))
    }
}

pub(crate) fn claim_pending(client: &Client, tx: &Sender<AppEvent>) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let Ok(notices) = client.claim_recovery_notices().await else {
            return;
        };
        if let Some(event) = event_of(notices) {
            let _ = tx.send(event).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use ellmgate_engine_api::Timestamp;
    use ellmgate_engine_api::recovery_notice::{RecoveredStore, RecoveryNoticeReason};

    use super::*;
    use crate::state::AppState;

    const TEXT: &str =
        "Local data on this device could not be opened and was set aside; sign in or enrol again.";

    fn notice(store: RecoveredStore, at_millis: u64) -> RecoveryNotice {
        RecoveryNotice {
            store,
            reason: RecoveryNoticeReason::KeyMalformed,
            recovered_at: Timestamp::from_millis(at_millis),
            message: String::from(TEXT),
        }
    }

    #[test]
    fn one_claim_is_shown_as_one_notification() {
        let mut app = AppState::new();
        let event = event_of(vec![
            notice(RecoveredStore::Sessions, 1_795_000_000_000),
            notice(RecoveredStore::ConfigTrust, 1_795_000_000_000),
        ])
        .expect("an event for a non-empty claim");
        assert!(app.apply(event).is_none());
        assert_eq!(app.unread_notifications(), 1);
    }

    #[test]
    fn every_later_claim_in_the_same_run_is_shown() {
        let mut app = AppState::new();
        for (store, at) in [
            (RecoveredStore::Sessions, 1_795_000_000_000),
            (RecoveredStore::ConfigTrust, 1_795_003_600_000),
        ] {
            let event = event_of(vec![notice(store, at)]).expect("event");
            assert!(app.apply(event).is_none());
        }
        assert_eq!(app.unread_notifications(), 2);
    }

    #[test]
    fn nothing_claimed_shows_nothing() {
        assert!(event_of(Vec::new()).is_none());
    }
}
