#![cfg(feature = "serde")]

use ellmgate_eid::{Eid, EidKind, mint};

#[test]
fn serialises_as_the_id_string() {
    let eid = mint(EidKind::Session);
    let json = serde_json::to_string(&eid).unwrap();
    assert_eq!(json, format!("\"{eid}\""));
    let back: Eid = serde_json::from_str(&json).unwrap();
    assert_eq!(back, eid);
}

#[test]
fn rejects_malformed_strings() {
    assert!(serde_json::from_str::<Eid>("\"ses_123\"").is_err());
    assert!(serde_json::from_str::<Eid>("42").is_err());
}
