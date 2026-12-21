use std::path::{Path, PathBuf};
use std::sync::Arc;

use ellmgate_engine_store::{FaultLatch, SessionOrigin};
use ellmgate_local_storage::{Binding, SecureStore};
use serde_json::{Value, json};

use super::*;
use crate::store::repository::{ForkRequest, SessionRecords, Transcripts, Truncate};

const WORKSPACE: &str = "ws_main";
const KEY: [u8; 32] = [0x5a; 32];

struct Root(PathBuf);

impl Root {
    fn new(label: &str) -> Self {
        Self(std::env::temp_dir().join(format!(
            "ellmgate-sqlite-repo-{label}-{}",
            crate::id_mint::scratch_token()
        )))
    }

    fn local(&self) -> PathBuf {
        self.0.join("local")
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn local_probe(
    _: &Path,
) -> ellmgate_engine_store::StoreResult<ellmgate_engine_store::FilesystemKind> {
    Ok(ellmgate_engine_store::FilesystemKind::Local)
}

fn secure(root: &Path, key: [u8; 32]) -> SecureStore {
    SecureStore::open_with_key(
        root.to_path_buf(),
        Binding::local("tester".into()).unwrap(),
        key,
    )
    .unwrap()
}

fn open_at(root: &Path, key: [u8; 32]) -> Result<SqliteRepository> {
    open(
        &secure(root, key),
        OpenOptions {
            fault: Arc::new(FaultLatch::new()),
            probe: Some(local_probe),
        },
    )
}

fn session(id: &str) -> Value {
    json!({ "id": id, "title": "t", "time": { "created": 1, "updated": 1 } })
}

fn message(session: &str, id: &str, role: &str, created: u64) -> Value {
    json!({ "id": id, "sessionId": session, "role": role, "time": { "created": created } })
}

fn part(session: &str, message: &str, id: &str, text: &str) -> Value {
    json!({ "id": id, "sessionId": session, "messageId": message, "type": "text", "text": text })
}

fn ids(transcript: &[Value]) -> Vec<String> {
    transcript
        .iter()
        .map(|entry| entry["info"]["id"].as_str().unwrap_or_default().to_owned())
        .collect()
}

#[test]
fn the_sentinel_is_written_before_any_row_and_names_the_database_store_id() {
    let root = Root::new("sentinel");
    let repository = open_at(&root.local(), KEY).unwrap();
    let sentinel: Sentinel = secure(&root.local(), KEY)
        .read_json(&SENTINEL_KEY)
        .unwrap()
        .unwrap();
    assert_eq!(sentinel.format, "ellmgate.store");
    assert_eq!(sentinel.schema, 1);
    assert_eq!(sentinel.database, "ellmgate.db");
    assert_eq!(sentinel.store_id, repository.store_id());
    drop(repository);
    assert_eq!(
        open_at(&root.local(), KEY).unwrap().store_id(),
        sentinel.store_id
    );
}

#[test]
fn a_database_without_its_sentinel_is_refused_and_latches_the_fault() {
    let root = Root::new("no-sentinel");
    drop(open_at(&root.local(), KEY).unwrap());
    std::fs::remove_file(root.local().join("meta").join("store.json")).unwrap();
    let fault = Arc::new(FaultLatch::new());
    let result = open(
        &secure(&root.local(), KEY),
        OpenOptions {
            fault: fault.clone(),
            probe: Some(local_probe),
        },
    );
    assert!(result.is_err());
    assert!(fault.is_faulted());
}

#[test]
fn a_database_copied_from_another_root_is_refused() {
    let first = Root::new("copy-a");
    let second = Root::new("copy-b");
    let source = open_at(&first.local(), KEY).unwrap();
    source
        .create_session(WORKSPACE, &session("sn_copied"), SessionOrigin::Local)
        .unwrap();
    drop(source);
    drop(open_at(&second.local(), KEY).unwrap());
    for suffix in ["", "-wal", "-shm"] {
        let name = format!("ellmgate.db{suffix}");
        let _ = std::fs::remove_file(second.local().join(&name));
        if first.local().join(&name).exists() {
            std::fs::copy(first.local().join(&name), second.local().join(&name)).unwrap();
        }
    }
    assert!(open_at(&second.local(), KEY).is_err());
}

#[test]
fn a_wrong_or_lost_key_fails_closed_instead_of_opening_an_empty_store() {
    let root = Root::new("wrong-key");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_keyed"), SessionOrigin::Local)
        .unwrap();
    drop(repository);
    assert!(open_at(&root.local(), [0x11; 32]).is_err());
}

#[test]
fn transcripts_are_ordered_by_seq_whatever_the_ids_or_client_clocks_say() {
    let root = Root::new("order");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_order"), SessionOrigin::Local)
        .unwrap();
    let written = ["mg_zzzz", "mg_aaaa", "mg_mmmm"];
    for (index, id) in written.iter().enumerate() {
        let created = 10_000 - u64::try_from(index).unwrap() * 1_000;
        let order = repository
            .put_message(WORKSPACE, &message("sn_order", id, "user", created))
            .unwrap();
        assert_eq!(order, i64::try_from(index + 1).unwrap());
    }
    for (index, id) in ["bk_z", "bk_a"].iter().enumerate() {
        repository
            .put_part(
                WORKSPACE,
                &part("sn_order", "mg_aaaa", id, &format!("p{index}")),
            )
            .unwrap();
    }
    repository
        .put_part(WORKSPACE, &part("sn_order", "mg_aaaa", "bk_z", "updated"))
        .unwrap();
    let transcript = repository.transcript(WORKSPACE, "sn_order").unwrap();
    assert_eq!(ids(&transcript), written);
    let parts = transcript[1]["parts"].as_array().unwrap();
    assert_eq!(parts[0]["id"], "bk_z");
    assert_eq!(parts[0]["text"], "updated");
    assert_eq!(parts[0]["order"], 1);
    assert_eq!(parts[1]["id"], "bk_a");
    assert_eq!(transcript[2]["info"]["order"], 3);
}

#[test]
fn fork_copies_rows_below_the_cutoff_with_fresh_ids_in_one_transaction() {
    let root = Root::new("fork");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_source"), SessionOrigin::Local)
        .unwrap();
    for (id, role) in [("mg_1", "user"), ("mg_2", "assistant"), ("mg_3", "user")] {
        let mut info = message("sn_source", id, role, 1);
        if role == "assistant" {
            info["parentId"] = json!("mg_1");
        }
        repository.put_message(WORKSPACE, &info).unwrap();
        repository
            .put_part(WORKSPACE, &part("sn_source", id, &format!("bk_{id}"), id))
            .unwrap();
    }
    let copied = repository
        .fork(
            WORKSPACE,
            ForkRequest {
                source_id: "sn_source",
                session: &session("sn_fork"),
                before_message: Some("mg_3"),
            },
        )
        .unwrap();
    assert_eq!(copied.len(), 2);
    let first = copied[0]["info"]["id"].as_str().unwrap();
    assert!(ellmgate_eid::is_eid(first, ellmgate_eid::EidKind::Message));
    assert_eq!(copied[1]["info"]["parentId"], first);
    assert_eq!(copied[0]["parts"][0]["text"], "mg_1");
    assert_eq!(copied[0]["parts"][0]["sessionId"], "sn_fork");
    assert!(
        repository
            .fork(
                WORKSPACE,
                ForkRequest {
                    source_id: "sn_source",
                    session: &session("sn_fork"),
                    before_message: None,
                },
            )
            .is_err()
    );
    assert_eq!(
        repository.transcript(WORKSPACE, "sn_fork").unwrap().len(),
        2
    );
}

const COPIED_RESULT: &str = "tr_01ka2czh01001g000000000000";

fn trigger_record(after: &str) -> Value {
    json!({
        "after": after,
        "results": [{
            "resultId": COPIED_RESULT,
            "sessionId": "sn_trig_source",
            "event": "file_changed",
            "action": "delegate_check",
            "name": "code-review",
            "outcome": "delegated",
            "childSessionId": "sn_reviewer",
            "createdAt": 5,
        }],
    })
}

#[test]
fn a_fork_points_copied_trigger_results_at_the_copied_message() {
    let root = Root::new("fork-triggers");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_trig_source"), SessionOrigin::Local)
        .unwrap();
    repository
        .put_message(
            WORKSPACE,
            &message("sn_trig_source", "mg_reply", "assistant", 1),
        )
        .unwrap();
    let mut feedback = message("sn_trig_source", "mg_feedback", "user", 2);
    feedback[crate::harness_triggers::history::FIELD] = trigger_record("mg_reply");
    repository.put_message(WORKSPACE, &feedback).unwrap();
    let copied = repository
        .fork(
            WORKSPACE,
            ForkRequest {
                source_id: "sn_trig_source",
                session: &session("sn_trig_fork"),
                before_message: None,
            },
        )
        .unwrap();
    let reply = copied[0]["info"]["id"].as_str().unwrap_or_default();
    let record = &copied[1]["info"][crate::harness_triggers::history::FIELD];
    assert_eq!(record["after"], reply);
    let result = &record["results"][0];
    assert!(result.get("childSessionId").is_none(), "{record}");
    assert_eq!(result["outcome"], "delegated");
    assert_ne!(result["resultId"], COPIED_RESULT);
    let source = repository
        .message(WORKSPACE, "sn_trig_source", "mg_feedback")
        .unwrap()
        .unwrap_or_default();
    assert_eq!(
        source[crate::harness_triggers::history::FIELD],
        trigger_record("mg_reply")
    );
}

#[test]
fn message_infos_read_a_session_without_its_blocks() {
    let root = Root::new("infos");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_infos"), SessionOrigin::Local)
        .unwrap();
    for id in ["mg_1", "mg_2"] {
        repository
            .put_message(WORKSPACE, &message("sn_infos", id, "user", 1))
            .unwrap();
        repository
            .put_part(WORKSPACE, &part("sn_infos", id, &format!("bk_{id}"), id))
            .unwrap();
    }
    let infos = repository.message_infos(WORKSPACE, "sn_infos").unwrap();
    let transcript = repository.transcript(WORKSPACE, "sn_infos").unwrap();
    let from_transcript: Vec<Value> = transcript
        .iter()
        .map(|entry| entry["info"].clone())
        .collect();
    assert_eq!(infos, from_transcript);
    assert!(infos.iter().all(|info| info.get("parts").is_none()));
}

#[test]
fn truncate_removes_later_messages_and_later_parts_together() {
    let root = Root::new("truncate");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_cut"), SessionOrigin::Local)
        .unwrap();
    for id in ["mg_1", "mg_2", "mg_3"] {
        repository
            .put_message(WORKSPACE, &message("sn_cut", id, "user", 1))
            .unwrap();
    }
    for id in ["bk_a", "bk_b", "bk_c"] {
        repository
            .put_part(WORKSPACE, &part("sn_cut", "mg_2", id, id))
            .unwrap();
    }
    let removed = repository
        .truncate(
            WORKSPACE,
            "sn_cut",
            Truncate {
                keep_through_message: "mg_2",
                drop_parts_after: Some("bk_a"),
            },
        )
        .unwrap();
    assert_eq!(removed.messages, vec!["mg_3"]);
    assert_eq!(
        removed.parts,
        vec![
            ("mg_2".to_owned(), "bk_b".to_owned()),
            ("mg_2".to_owned(), "bk_c".to_owned())
        ]
    );
    let transcript = repository.transcript(WORKSPACE, "sn_cut").unwrap();
    assert_eq!(ids(&transcript), vec!["mg_1", "mg_2"]);
    assert_eq!(transcript[1]["parts"].as_array().unwrap().len(), 1);
}

#[test]
fn every_session_query_is_scoped_by_workspace() {
    let root = Root::new("scope");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(WORKSPACE, &session("sn_mine"), SessionOrigin::Local)
        .unwrap();
    repository
        .put_message(WORKSPACE, &message("sn_mine", "mg_mine", "user", 1))
        .unwrap();
    repository
        .put_part(WORKSPACE, &part("sn_mine", "mg_mine", "bk_mine", "x"))
        .unwrap();
    let other = "ws_other";
    assert!(repository.session(other, "sn_mine").unwrap().is_none());
    assert!(repository.sessions(other).unwrap().is_empty());
    assert!(repository.transcript(other, "sn_mine").unwrap().is_empty());
    assert!(
        repository
            .message(other, "sn_mine", "mg_mine")
            .unwrap()
            .is_none()
    );
    assert!(repository.part(other, "bk_mine").unwrap().is_none());
    assert!(!repository.delete_session(other, "sn_mine").unwrap());
    assert!(
        repository
            .put_message(other, &message("sn_mine", "mg_other", "user", 1))
            .is_err()
    );
    assert!(repository.session(WORKSPACE, "sn_mine").unwrap().is_some());
}

#[test]
fn record_content_never_reaches_the_database_files_in_plaintext() {
    let root = Root::new("plaintext");
    let repository = open_at(&root.local(), KEY).unwrap();
    repository
        .create_session(
            WORKSPACE,
            &json!({ "id": "sn_plain", "title": "needle-title", "directory": "/needle/dir" }),
            SessionOrigin::Local,
        )
        .unwrap();
    repository
        .put_message(WORKSPACE, &message("sn_plain", "mg_plain", "user", 1))
        .unwrap();
    repository
        .put_part(
            WORKSPACE,
            &part("sn_plain", "mg_plain", "bk_plain", "needle-content"),
        )
        .unwrap();
    for name in ["ellmgate.db", "ellmgate.db-wal"] {
        let Ok(raw) = std::fs::read(root.local().join(name)) else {
            continue;
        };
        assert!(!raw.windows(6).any(|window| window == b"needle"), "{name}");
    }
}
