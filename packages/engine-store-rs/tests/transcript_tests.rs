#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use ellmgate_engine_store::{
    NewBlock, NewMessage, NewSession, Role, SessionOrigin, SessionStateKind, StoreError,
    VersionedPut,
};

fn message(id: &str) -> NewMessage<'_> {
    NewMessage {
        id,
        role: Role::User,
        created_ms: 5,
        body: b"{\"v\":1}",
    }
}

#[test]
fn put_message_inserts_once_then_overwrites_without_changing_seq() {
    let scratch = ScratchDir::new("putmsg");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let first = store
        .put_message(WORKSPACE, SESSION, message("mg_a"))
        .unwrap();
    let second = store
        .put_message(WORKSPACE, SESSION, message("mg_b"))
        .unwrap();
    let again = store
        .put_message(
            WORKSPACE,
            SESSION,
            NewMessage {
                body: b"{\"v\":1,\"x\":2}",
                ..message("mg_a")
            },
        )
        .unwrap();
    assert_eq!((first.seq, second.seq, again.seq), (1, 2, 1));
    assert_eq!(again.rv, 2);
    let row = store.message(WORKSPACE, SESSION, "mg_a").unwrap().unwrap();
    assert_eq!(row.body.as_slice(), b"{\"v\":1,\"x\":2}");
    assert!(store.message("other", SESSION, "mg_a").unwrap().is_none());
}

#[test]
fn put_block_upserts_and_refuses_moving_a_block_to_another_message() {
    let scratch = ScratchDir::new("putblk");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    store
        .put_message(WORKSPACE, SESSION, message("mg_a"))
        .unwrap();
    store
        .put_message(WORKSPACE, SESSION, message("mg_b"))
        .unwrap();
    let block = |id, kind| NewBlock {
        id,
        block_type: kind,
        body: b"{}",
    };
    store
        .put_block(WORKSPACE, "mg_b", block("bk_2", "text"))
        .unwrap();
    store
        .put_block(WORKSPACE, "mg_a", block("bk_1", "text"))
        .unwrap();
    let updated = store
        .put_block(WORKSPACE, "mg_a", block("bk_1", "tool"))
        .unwrap();
    assert_eq!((updated.seq, updated.rv), (1, 2));
    assert_eq!(
        store
            .put_block(WORKSPACE, "mg_b", block("bk_1", "text"))
            .unwrap_err(),
        StoreError::Conflict
    );
    let ordered: Vec<(String, String)> = store
        .session_blocks(WORKSPACE, SESSION)
        .unwrap()
        .into_iter()
        .map(|row| (row.id, row.block_type))
        .collect();
    assert_eq!(
        ordered,
        vec![
            ("bk_1".to_owned(), "tool".to_owned()),
            ("bk_2".to_owned(), "text".to_owned())
        ]
    );
    assert!(store.delete_block(WORKSPACE, "mg_a", "bk_1").unwrap());
    assert!(!store.delete_block(WORKSPACE, "mg_a", "bk_1").unwrap());
    assert!(store.delete_message(WORKSPACE, SESSION, "mg_b").unwrap());
    assert!(store.session_blocks(WORKSPACE, SESSION).unwrap().is_empty());
}

#[test]
fn a_failed_transaction_leaves_nothing_behind() {
    let scratch = ScratchDir::new("txn");
    let root = scratch.root();
    let mut store = open(&root);
    let result = store.transaction(|tx| {
        tx.create_session(NewSession {
            id: "sn_fork",
            workspace_id: WORKSPACE,
            parent_id: None,
            created_ms: 1,
            updated_ms: 1,
            origin: SessionOrigin::Fork,
            body: b"{}",
        })?;
        tx.append_message(WORKSPACE, "sn_fork", message("mg_1"))?;
        tx.append_message(WORKSPACE, "sn_missing", message("mg_2"))
    });
    assert_eq!(result.unwrap_err(), StoreError::NotFound);
    assert!(store.session(WORKSPACE, "sn_fork").unwrap().is_none());
    assert!(!store.fault().is_faulted());
}

#[test]
fn children_all_sessions_workspaces_and_state_replacement() {
    let scratch = ScratchDir::new("lists");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    store
        .create_session(NewSession {
            id: "sn_child",
            workspace_id: WORKSPACE,
            parent_id: Some(SESSION),
            created_ms: 2,
            updated_ms: 2,
            origin: SessionOrigin::Child,
            body: b"{}",
        })
        .unwrap();
    store
        .create_session(NewSession {
            id: "sn_elsewhere",
            workspace_id: "ws_other",
            parent_id: None,
            created_ms: 3,
            updated_ms: 3,
            origin: SessionOrigin::Local,
            body: b"{}",
        })
        .unwrap();
    let children = store.child_sessions(WORKSPACE, SESSION).unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].id, "sn_child");
    assert!(
        store
            .child_sessions("ws_other", SESSION)
            .unwrap()
            .is_empty()
    );
    assert_eq!(store.all_sessions().unwrap().len(), 3);
    for id in ["ws_b", "ws_a"] {
        store
            .put_workspace(
                id,
                VersionedPut {
                    expected_rv: None,
                    updated_ms: 1,
                    body: b"{}",
                },
            )
            .unwrap();
    }
    let ids: Vec<String> = store
        .workspaces()
        .unwrap()
        .into_iter()
        .map(|row| row.id)
        .collect();
    assert_eq!(ids, vec!["ws_a", "ws_b"]);
    let first = store
        .replace_session_state(WORKSPACE, SESSION, SessionStateKind::Todo, b"[1]")
        .unwrap();
    let second = store
        .replace_session_state(WORKSPACE, SESSION, SessionStateKind::Todo, b"[2]")
        .unwrap();
    assert_eq!((first, second), (1, 2));
    assert_eq!(
        store
            .session_state(WORKSPACE, SESSION, SessionStateKind::Todo)
            .unwrap()
            .unwrap()
            .body
            .as_slice(),
        b"[2]"
    );
}
