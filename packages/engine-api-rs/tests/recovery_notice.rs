use ellmgate_engine_api::recovery_notice::{
    RecoveredStore, RecoveryNotice, RecoveryNoticeList, RecoveryNoticeReason,
};
use serde_json::json;

#[test]
fn every_engine_store_name_maps_to_a_closed_store_label() {
    let cases = [
        ("local", RecoveredStore::Sessions),
        ("config-trust", RecoveredStore::ConfigTrust),
        ("device-credential", RecoveredStore::DeviceCredential),
        ("gateway-device-proof", RecoveredStore::DeviceCredential),
        ("managed-secrets", RecoveredStore::ManagedSecrets),
        ("network-proxy", RecoveredStore::NetworkProxy),
        ("identity-cache", RecoveredStore::SignIn),
    ];
    for (name, expected) in cases {
        assert_eq!(RecoveredStore::from_store_name(name), expected, "{name}");
    }
}

#[test]
fn a_namespace_named_after_an_account_is_never_sent() {
    let hashed = "3f1c0a6e2b9d4f5a8c7e6d5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f";
    assert_eq!(
        RecoveredStore::from_store_name(hashed),
        RecoveredStore::Other
    );
    assert_eq!(
        RecoveredStore::from_store_name("../local"),
        RecoveredStore::Other
    );
}

#[test]
fn reason_codes_are_the_closed_recovery_set() {
    for code in [
        "key_malformed",
        "key_missing",
        "key_rejected",
        "incompatible_data",
    ] {
        let reason = RecoveryNoticeReason::from_code(code).expect("known code");
        assert_eq!(serde_json::to_value(reason).expect("encodes"), json!(code));
    }
    assert_eq!(RecoveryNoticeReason::from_code("key_stolen"), None);
}

#[test]
fn a_notice_list_refuses_an_unknown_store_or_reason() {
    let notice = json!({
        "store": "sessions",
        "reason": "key_missing",
        "recoveredAt": "2026-11-23T04:12:09.000Z",
        "message": "text"
    });
    assert!(serde_json::from_value::<RecoveryNotice>(notice.clone()).is_ok());
    let mut unknown_store = notice.clone();
    unknown_store["store"] = json!("C:/Users/someone");
    assert!(serde_json::from_value::<RecoveryNotice>(unknown_store).is_err());
    let mut unknown_reason = notice;
    unknown_reason["reason"] = json!("deleted");
    assert!(serde_json::from_value::<RecoveryNotice>(unknown_reason).is_err());
    let list: RecoveryNoticeList =
        serde_json::from_value(json!({ "data": [] })).expect("empty list");
    assert!(list.data.is_empty());
}
