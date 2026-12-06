#![allow(clippy::unwrap_used)]

mod common;

use std::collections::HashSet;
use std::sync::Arc;

use common::*;
use ellmgate_engine_store::crypto::{NONCE_LEN, ROW_MAGIC};
use ellmgate_engine_store::{
    FaultLatch, RowContext, SessionStateKind, Store, StoreError, StoreKey, VersionedPut,
};

fn ctx<'a>(table: &'a str, id: &'a str, rv: u64) -> RowContext<'a> {
    RowContext {
        table,
        id,
        rv,
        body_version: 1,
    }
}

#[test]
fn a_sealed_row_opens_only_under_its_own_table_id_rv_and_body_version() {
    let cipher = cipher();
    let sealed = cipher
        .seal_row(ctx("message", "mg_a", 1), b"hello")
        .unwrap();
    assert_eq!(&sealed[..8], ROW_MAGIC);
    assert_eq!(
        cipher
            .open_row(ctx("message", "mg_a", 1), &sealed)
            .unwrap()
            .as_slice(),
        b"hello"
    );
    for wrong in [
        ctx("block", "mg_a", 1),
        ctx("message", "mg_b", 1),
        ctx("message", "mg_a", 2),
        RowContext {
            body_version: 2,
            ..ctx("message", "mg_a", 1)
        },
    ] {
        assert!(matches!(
            cipher.open_row(wrong, &sealed),
            Err(StoreError::Faulted { .. })
        ));
    }
}

#[test]
fn rows_are_bound_to_the_store_key_root_and_binding() {
    let sealed = cipher().seal_row(ctx("session", "sn_a", 1), b"x").unwrap();
    let mut other_key = test_key();
    other_key[0] ^= 1;
    for other in [
        cipher_with(other_key, [9u8; 32], b"{\"kind\":\"local\"}"),
        cipher_with(test_key(), [8u8; 32], b"{\"kind\":\"local\"}"),
        cipher_with(test_key(), [9u8; 32], b"{\"kind\":\"identity\"}"),
    ] {
        assert!(other.open_row(ctx("session", "sn_a", 1), &sealed).is_err());
    }
}

#[test]
fn per_row_keys_differ_by_table_and_id() {
    let cipher = cipher();
    let keys = [
        cipher.row_key("message", "mg_a").unwrap(),
        cipher.row_key("message", "mg_b").unwrap(),
        cipher.row_key("block", "mg_a").unwrap(),
        cipher.row_key("messag", "emg_a").unwrap(),
    ];
    let distinct: HashSet<[u8; 32]> = keys.iter().map(|key| **key).collect();
    assert_eq!(distinct.len(), keys.len());
    assert_eq!(*cipher.row_key("message", "mg_a").unwrap(), *keys[0]);
}

#[test]
fn ten_thousand_writes_to_one_row_never_reuse_a_nonce() {
    let cipher = cipher();
    let nonces: HashSet<Vec<u8>> = (1..=10_000u64)
        .map(|rv| {
            let sealed = cipher.seal_row(ctx("block", "bk_a", rv), b"chunk").unwrap();
            sealed[8..8 + NONCE_LEN].to_vec()
        })
        .collect();
    assert_eq!(nonces.len(), 10_000);
}

#[test]
fn the_store_key_must_be_32_bytes() {
    assert!(StoreKey::from_slice(&[0u8; 31]).is_err());
    assert!(StoreKey::from_slice(&[0u8; 32]).is_ok());
}

#[test]
fn bodies_are_not_stored_in_plaintext() {
    let scratch = ScratchDir::new("plain");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    append(&mut store, SESSION, b"top secret transcript text");
    let body: Vec<u8> = raw(&root)
        .query_row("SELECT body FROM message", [], |row| row.get(0))
        .unwrap();
    assert!(!body.windows(6).any(|window| window == b"secret"));
    assert_eq!(&body[..8], ROW_MAGIC);
}

#[test]
fn a_body_moved_to_another_row_latches_the_fault() {
    let scratch = ScratchDir::new("moved");
    let root = scratch.root();
    let fault = Arc::new(FaultLatch::new());
    let mut store = open_with_fault(&root, fault.clone());
    create_session(&mut store, SESSION);
    let (first, _) = append(&mut store, SESSION, b"one");
    let (second, _) = append(&mut store, SESSION, b"two");
    let conn = raw(&root);
    let body: Vec<u8> = conn
        .query_row("SELECT body FROM message WHERE id = ?1", [&first], |row| {
            row.get(0)
        })
        .unwrap();
    conn.execute(
        "UPDATE message SET body = ?1 WHERE id = ?2",
        rusqlite::params![body, second],
    )
    .unwrap();
    let error = store.messages(WORKSPACE, SESSION).unwrap_err();
    assert_eq!(error.code(), "storage_fault");
    assert!(fault.is_faulted());
    assert_eq!(fault.table().as_deref(), Some("message"));
    assert!(matches!(
        store.session(WORKSPACE, SESSION),
        Err(StoreError::Faulted { .. })
    ));
}

#[test]
fn a_body_moved_to_another_table_fails() {
    let scratch = ScratchDir::new("table");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    store
        .put_session_state(WORKSPACE, SESSION, SessionStateKind::Todo, None, b"[]")
        .unwrap();
    let conn = raw(&root);
    let body: Vec<u8> = conn
        .query_row("SELECT body FROM session WHERE id = ?1", [SESSION], |row| {
            row.get(0)
        })
        .unwrap();
    conn.execute("UPDATE session_state SET body = ?1", [body])
        .unwrap();
    assert!(matches!(
        store.session_state(WORKSPACE, SESSION, SessionStateKind::Todo),
        Err(StoreError::Faulted { table: Some(table) }) if table == "session_state"
    ));
}

#[test]
fn a_tampered_body_or_rolled_back_rv_latches_the_fault() {
    let scratch = ScratchDir::new("tamper");
    let root = scratch.root();
    let mut store = open(&root);
    store
        .put_workspace(
            "ws_a",
            VersionedPut {
                expected_rv: None,
                updated_ms: 1,
                body: b"{}",
            },
        )
        .unwrap();
    raw(&root)
        .execute("UPDATE workspace SET rv = 2", [])
        .unwrap();
    assert!(store.workspace("ws_a").is_err());
    assert!(store.fault().is_faulted());
    let mut reopened = Store::open(&root, cipher(), options()).unwrap();
    raw(&root)
        .execute("UPDATE workspace SET rv = 1", [])
        .unwrap();
    assert_eq!(
        reopened.workspace("ws_a").unwrap().unwrap().body.as_slice(),
        b"{}"
    );
    raw(&root)
        .execute(
            "UPDATE workspace SET body = CAST(substr(body, 1, length(body) - 1) || CASE WHEN substr(body, -1) = X'00' THEN X'01' ELSE X'00' END AS BLOB)",
            [],
        )
        .unwrap();
    assert!(reopened.workspace("ws_a").is_err());
    assert!(
        reopened
            .put_workspace(
                "ws_b",
                VersionedPut {
                    expected_rv: None,
                    updated_ms: 1,
                    body: b"{}",
                },
            )
            .is_err()
    );
}

#[test]
fn a_store_opened_with_the_wrong_key_cannot_read_rows() {
    let scratch = ScratchDir::new("wrongkey");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    drop(store);
    let mut key = test_key();
    key[31] ^= 0xff;
    let other = Store::open(
        &root,
        cipher_with(key, [9u8; 32], b"{\"kind\":\"local\"}"),
        options(),
    )
    .unwrap();
    assert!(matches!(
        other.session(WORKSPACE, SESSION),
        Err(StoreError::Faulted { .. })
    ));
}
