use serde_json::json;

use super::*;
use crate::config_trust::ANCHOR_NAMESPACES;
use crate::enrollment::anchor::TrustAnchor;
use crate::enrollment::console_scoped::write_console_scoped;
use crate::enrollment::protocol::DeviceSigningKey;
use crate::enrollment::schema::user_key::{Binding, OsAccount};
use crate::enrollment::test_console::user_key::REGISTERED_KEY_ID;
use crate::enrollment::test_console::{self, DEPLOYMENT, ENROLLMENT, Mode};
use crate::enrollment::user_key_store::{UserKey, load, save, subject_hash};

fn clean_store() -> SecureStore {
    let store = crate::test_store::thread_store("user-key-session", "user-key-session", [0x49; 32])
        .expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn stored_key(store: &SecureStore, console: &AdminConsole) -> String {
    let key = DeviceSigningKey::from_test_seed([41; 32]);
    let public_key = key.public_key();
    let user_key = UserKey {
        enrollment_id: String::from(ENROLLMENT),
        user_key_id: String::from(REGISTERED_KEY_ID),
        subject_hash: subject_hash(&crate::storage::StorageBinding {
            tenant_id: String::from("tenant-1"),
            issuer: String::from("https://idp.example.com"),
            subject: String::from("user-a"),
        })
        .expect("hash"),
        os_account: OsAccount::try_from(String::from(
            "NmCc1lqna059FA8dJkG5VaH_7A9UtQbt_RDIu8e6ePE",
        ))
        .expect("os account"),
        binding: Binding::Asserted,
        attested_at: None,
        key,
    };
    save(store, console, &user_key).expect("save");
    let (kid, signing) = test_console::signing_public_key();
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(crate::config_signature::PublicKey {
            kid,
            public_key: signing,
        })
    };
    write_console_scoped(store, ANCHOR_NAMESPACES, console, &anchor).expect("anchor");
    public_key
}

#[tokio::test]
async fn an_idp_refusal_relinquishes_the_key_at_the_console_and_forgets_it() {
    let _lock = crate::enrollment::managed_user_key::state_test_lock();
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    let store = clean_store();
    let public_key = stored_key(&store, &console);
    if let Ok(mut seen) = mock.seen.lock() {
        seen.user_key
            .keys
            .insert(String::from(REGISTERED_KEY_ID), public_key);
    }
    let forgotten = relinquish_with(
        store.clone(),
        crate::enrollment::client::http_client(),
        &console,
        true,
        crate::clock::now_ms() / 1000,
    )
    .await;
    assert!(forgotten);
    assert!(load(&store, &console).expect("load").is_none());
    let relinquished = mock
        .seen
        .lock()
        .map(|seen| seen.user_key.relinquished.clone())
        .expect("seen");
    assert_eq!(
        relinquished,
        vec![(
            String::from(REGISTERED_KEY_ID),
            json!({ "reason": "idp_refused" })
        )]
    );
}

#[tokio::test]
async fn a_plain_relinquish_sends_an_empty_object_and_an_unreachable_console_still_forgets() {
    let _lock = crate::enrollment::managed_user_key::state_test_lock();
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    let store = clean_store();
    let public_key = stored_key(&store, &console);
    if let Ok(mut seen) = mock.seen.lock() {
        seen.user_key
            .keys
            .insert(String::from(REGISTERED_KEY_ID), public_key);
    }
    assert!(
        relinquish_with(
            store.clone(),
            crate::enrollment::client::http_client(),
            &console,
            false,
            crate::clock::now_ms() / 1000,
        )
        .await
    );
    let relinquished = mock
        .seen
        .lock()
        .map(|seen| seen.user_key.relinquished.clone())
        .expect("seen");
    assert_eq!(relinquished[0].1, json!({}));
    drop(mock);
    stored_key(&store, &console);
    assert!(
        relinquish_with(
            store.clone(),
            crate::enrollment::client::http_client(),
            &console,
            true,
            crate::clock::now_ms() / 1000,
        )
        .await
    );
    assert!(load(&store, &console).expect("load").is_none());
}

#[test]
fn end_reasons_are_a_strict_enum() {
    assert_eq!(
        serde_json::from_value::<EndReason>(json!("signed_out")).ok(),
        Some(EndReason::SignedOut)
    );
    assert_eq!(
        serde_json::from_value::<EndReason>(json!("idp_refused")).ok(),
        Some(EndReason::IdpRefused)
    );
    for invalid in [json!("expired"), json!(""), json!(null), json!(1)] {
        assert!(serde_json::from_value::<EndReason>(invalid).is_err());
    }
}
