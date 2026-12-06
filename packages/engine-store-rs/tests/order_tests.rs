#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use ellmgate_engine_store::{
    NewBlock, NewCheckpoint, NewMessage, NewSession, Role, SessionOrigin, SessionStateKind,
    SessionUpdate, StoreError, VersionedPut,
};

#[test]
fn messages_take_increasing_seq_and_read_back_in_seq_order() {
    let scratch = ScratchDir::new("seq");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let ids = ["mg_zzzz", "mg_aaaa", "mg_mmmm"];
    for (index, id) in ids.iter().enumerate() {
        let appended = store
            .append_message(
                WORKSPACE,
                SESSION,
                NewMessage {
                    id,
                    role: if index % 2 == 0 {
                        Role::User
                    } else {
                        Role::Assistant
                    },
                    created_ms: 10_000 - i64::try_from(index).unwrap(),
                    body: id.as_bytes(),
                },
            )
            .unwrap();
        assert_eq!(appended.seq, i64::try_from(index + 1).unwrap());
        assert_eq!(appended.rv, 1);
    }
    let read: Vec<String> = store
        .messages(WORKSPACE, SESSION)
        .unwrap()
        .into_iter()
        .map(|row| {
            assert_eq!(row.body.as_slice(), row.id.as_bytes());
            row.id
        })
        .collect();
    assert_eq!(read, ids);
    assert_eq!(
        store.session(WORKSPACE, SESSION).unwrap().unwrap().next_seq,
        4
    );
}

#[test]
fn blocks_take_seq_per_message_and_updates_keep_seq() {
    let scratch = ScratchDir::new("blocks");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let (message, _) = append(&mut store, SESSION, b"m");
    for (index, id) in ["bk_c", "bk_a", "bk_b"].iter().enumerate() {
        let appended = store
            .append_block(
                WORKSPACE,
                &message,
                NewBlock {
                    id,
                    block_type: "text",
                    body: b"{\"v\":1}",
                },
            )
            .unwrap();
        assert_eq!(appended.seq, i64::try_from(index + 1).unwrap());
    }
    let rv = store
        .update_block(WORKSPACE, "bk_a", 1, b"{\"v\":1,\"text\":\"x\"}")
        .unwrap();
    assert_eq!(rv, 2);
    let blocks = store.blocks(WORKSPACE, &message).unwrap();
    let order: Vec<(&str, i64, u64)> = blocks
        .iter()
        .map(|block| (block.id.as_str(), block.seq, block.rv))
        .collect();
    assert_eq!(order, vec![("bk_c", 1, 1), ("bk_a", 2, 2), ("bk_b", 3, 1)]);
    assert_eq!(blocks[1].body.as_slice(), b"{\"v\":1,\"text\":\"x\"}");
    assert_eq!(blocks[1].session_id, SESSION);
}

#[test]
fn a_stale_row_version_is_a_conflict_not_a_fault() {
    let scratch = ScratchDir::new("conflict");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let (message, _) = append(&mut store, SESSION, b"a");
    assert_eq!(
        store.update_message(WORKSPACE, &message, 1, b"b").unwrap(),
        2
    );
    assert_eq!(
        store
            .update_message(WORKSPACE, &message, 1, b"c")
            .unwrap_err(),
        StoreError::Conflict
    );
    let update = SessionUpdate {
        expected_rv: 1,
        updated_ms: 5_000,
        archived_ms: Some(5_000),
        body: b"{\"v\":1,\"title\":\"renamed\"}",
    };
    assert_eq!(store.update_session(WORKSPACE, SESSION, update).unwrap(), 2);
    assert_eq!(
        store
            .update_session(WORKSPACE, SESSION, update)
            .unwrap_err(),
        StoreError::Conflict
    );
    let row = store.session(WORKSPACE, SESSION).unwrap().unwrap();
    assert_eq!(row.rv, 2);
    assert_eq!(row.archived_ms, Some(5_000));
    assert_eq!(row.body.as_slice(), b"{\"v\":1,\"title\":\"renamed\"}");
    assert!(!store.fault().is_faulted());
}

#[test]
fn revert_removes_rows_after_the_point_and_never_reuses_seq() {
    let scratch = ScratchDir::new("revert");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let (_, _) = append(&mut store, SESSION, b"1");
    let (second, _) = append(&mut store, SESSION, b"2");
    let (third, _) = append(&mut store, SESSION, b"3");
    store
        .append_block(
            WORKSPACE,
            &third,
            NewBlock {
                id: "bk_third",
                block_type: "text",
                body: b"x",
            },
        )
        .unwrap();
    assert_eq!(store.revert_after(WORKSPACE, SESSION, 2).unwrap(), 1);
    let left: Vec<i64> = store
        .messages(WORKSPACE, SESSION)
        .unwrap()
        .iter()
        .map(|row| row.seq)
        .collect();
    assert_eq!(left, vec![1, 2]);
    assert!(store.blocks(WORKSPACE, &third).unwrap().is_empty());
    let (_, next) = append(&mut store, SESSION, b"4");
    assert_eq!(next, 4);
    assert!(store.blocks(WORKSPACE, &second).unwrap().is_empty());
}

#[test]
fn session_reads_and_writes_are_scoped_by_workspace() {
    let scratch = ScratchDir::new("scope");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let (message, _) = append(&mut store, SESSION, b"m");
    let other = "ws_other";
    assert!(store.session(other, SESSION).unwrap().is_none());
    assert!(store.messages(other, SESSION).unwrap().is_empty());
    assert_eq!(
        store
            .append_message(
                other,
                SESSION,
                NewMessage {
                    id: "mg_x",
                    role: Role::User,
                    created_ms: 1,
                    body: b"x",
                },
            )
            .unwrap_err(),
        StoreError::NotFound
    );
    assert_eq!(
        store.update_message(other, &message, 1, b"y").unwrap_err(),
        StoreError::Conflict
    );
    assert!(!store.delete_session(other, SESSION).unwrap());
    assert!(store.delete_session(WORKSPACE, SESSION).unwrap());
    assert!(store.messages(WORKSPACE, SESSION).unwrap().is_empty());
}

#[test]
fn sessions_list_newest_first_and_children_keep_their_parent_link() {
    let scratch = ScratchDir::new("list");
    let root = scratch.root();
    let mut store = open(&root);
    for (id, created) in [("sn_a", 1), ("sn_b", 3), ("sn_c", 2)] {
        store
            .create_session(NewSession {
                id,
                workspace_id: WORKSPACE,
                parent_id: None,
                created_ms: created,
                updated_ms: created,
                origin: SessionOrigin::Local,
                body: b"{}",
            })
            .unwrap();
    }
    store
        .create_session(NewSession {
            id: "sn_child",
            workspace_id: WORKSPACE,
            parent_id: Some("sn_a"),
            created_ms: 0,
            updated_ms: 0,
            origin: SessionOrigin::Child,
            body: b"{}",
        })
        .unwrap();
    let ids: Vec<String> = store
        .list_sessions(WORKSPACE, 10)
        .unwrap()
        .into_iter()
        .map(|row| row.id)
        .collect();
    assert_eq!(ids, vec!["sn_b", "sn_c", "sn_a", "sn_child"]);
    assert!(store.delete_session(WORKSPACE, "sn_a").unwrap());
    let child = store.session(WORKSPACE, "sn_child").unwrap().unwrap();
    assert_eq!(child.parent_id, None);
    assert_eq!(child.origin, SessionOrigin::Child);
    assert_eq!(store.list_sessions(WORKSPACE, 1).unwrap().len(), 1);
}

#[test]
fn duplicate_ids_and_bad_ids_are_request_errors() {
    let scratch = ScratchDir::new("dupes");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    let error = store
        .create_session(NewSession {
            id: SESSION,
            workspace_id: WORKSPACE,
            parent_id: None,
            created_ms: 1,
            updated_ms: 1,
            origin: SessionOrigin::Fork,
            body: b"{}",
        })
        .unwrap_err();
    assert_eq!(error, StoreError::Constraint);
    for bad in ["", "../x", "a b", "x\0y"] {
        assert!(matches!(
            store.append_message(
                WORKSPACE,
                SESSION,
                NewMessage {
                    id: bad,
                    role: Role::User,
                    created_ms: 1,
                    body: b"x",
                },
            ),
            Err(StoreError::InvalidInput(_))
        ));
    }
    assert!(!store.fault().is_faulted());
}

#[test]
fn checkpoints_state_workspaces_and_memory_round_trip() {
    let scratch = ScratchDir::new("records");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    store
        .add_checkpoint(
            WORKSPACE,
            NewCheckpoint {
                id: "cp_1",
                session_id: SESSION,
                message_id: "mg_1",
                created_ms: 5,
                body: br#"{"name":"a","tree":"abc"}"#,
            },
        )
        .unwrap();
    let checkpoints = store.checkpoints(WORKSPACE, SESSION).unwrap();
    assert_eq!(checkpoints.len(), 1);
    assert_eq!(
        checkpoints[0].body.as_slice(),
        br#"{"name":"a","tree":"abc"}"#
    );
    assert!(store.checkpoints("ws_other", SESSION).unwrap().is_empty());
    assert!(store.delete_checkpoint(WORKSPACE, "cp_1").unwrap());

    let rv = store
        .put_session_state(WORKSPACE, SESSION, SessionStateKind::Diff, None, b"[]")
        .unwrap();
    assert_eq!(
        store
            .put_session_state(WORKSPACE, SESSION, SessionStateKind::Diff, None, b"[]")
            .unwrap_err(),
        StoreError::Conflict
    );
    let rv = store
        .put_session_state(WORKSPACE, SESSION, SessionStateKind::Diff, Some(rv), b"[1]")
        .unwrap();
    let state = store
        .session_state(WORKSPACE, SESSION, SessionStateKind::Diff)
        .unwrap()
        .unwrap();
    assert_eq!((state.rv, state.body.as_slice()), (rv, b"[1]".as_slice()));
    assert!(
        store
            .session_state(WORKSPACE, SESSION, SessionStateKind::Todo)
            .unwrap()
            .is_none()
    );

    let put = VersionedPut {
        expected_rv: None,
        updated_ms: 1,
        body: b"{\"dir\":\"x\"}",
    };
    assert_eq!(store.put_workspace("ws_a", put).unwrap(), 1);
    assert_eq!(
        store.put_workspace("ws_a", put).unwrap_err(),
        StoreError::Conflict
    );
    assert_eq!(
        store
            .put_workspace(
                "ws_a",
                VersionedPut {
                    expected_rv: Some(1),
                    ..put
                }
            )
            .unwrap(),
        2
    );
    assert_eq!(store.workspace("ws_a").unwrap().unwrap().rv, 2);

    store.put_memory_fact("ws_a", "mem_1", put).unwrap();
    store
        .put_memory_fact(
            "ws_a",
            "mem_2",
            VersionedPut {
                updated_ms: 9,
                ..put
            },
        )
        .unwrap();
    let facts: Vec<String> = store
        .memory_facts("ws_a")
        .unwrap()
        .into_iter()
        .map(|fact| fact.id)
        .collect();
    assert_eq!(facts, vec!["mem_2", "mem_1"]);
    assert!(store.delete_memory_fact("ws_a", "mem_1").unwrap());
    assert!(!store.delete_memory_fact("ws_b", "mem_2").unwrap());
}
