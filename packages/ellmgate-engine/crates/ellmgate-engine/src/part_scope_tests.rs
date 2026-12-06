use ellmgate_engine_store::SessionOrigin;
use serde_json::json;

use super::*;

const DIRECTORY: &str = "";

fn storage() -> Storage {
    Storage::at(std::env::temp_dir().join(format!(
        "ellmgate-part-scope-{}-{}",
        std::process::id(),
        crate::id_mint::scratch_token()
    )))
}

fn part(session: &str, message: &str, id: &str) -> Value {
    json!({ "id": id, "messageId": message, "sessionId": session, "type": "text", "text": "x" })
}

fn target<'a>(session_id: &'a str, message_id: &'a str, part_id: &'a str) -> PartRef<'a> {
    PartRef {
        session_id,
        message_id,
        part_id,
    }
}

fn seeded() -> Storage {
    let storage = storage();
    let repository = storage.repository().unwrap();
    let workspace = crate::store::workspace_of(DIRECTORY);
    for session in ["ses_a", "ses_b"] {
        repository
            .create_session(&workspace, &json!({ "id": session }), SessionOrigin::Local)
            .unwrap();
    }
    repository
        .put_message(
            &workspace,
            &json!({ "id": "msg_a", "sessionId": "ses_a", "role": "user" }),
        )
        .unwrap();
    repository
        .put_message(
            &workspace,
            &json!({ "id": "msg_b", "sessionId": "ses_b", "role": "user" }),
        )
        .unwrap();
    repository
        .put_part(&workspace, &part("ses_a", "msg_a", "prt_a"))
        .unwrap();
    storage
}

#[test]
fn accepts_an_update_to_an_existing_part_of_the_path_message_and_session() {
    let storage = seeded();
    assert!(part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_a", "msg_a", "prt_a"),
        &part("ses_a", "msg_a", "prt_a")
    ));
}

#[test]
fn rejects_a_body_whose_ids_differ_from_the_path() {
    let storage = seeded();
    for body in [
        part("ses_b", "msg_a", "prt_a"),
        part("ses_a", "msg_b", "prt_a"),
        part("ses_a", "msg_a", "prt_b"),
        json!({ "type": "text" }),
    ] {
        assert!(!part_belongs_to(
            &storage,
            DIRECTORY,
            target("ses_a", "msg_a", "prt_a"),
            &body
        ));
    }
}

#[test]
fn rejects_a_path_session_that_does_not_own_the_message() {
    let storage = seeded();
    assert!(!part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_b", "msg_a", "prt_a"),
        &part("ses_b", "msg_a", "prt_a")
    ));
}

#[test]
fn rejects_a_part_that_does_not_exist_yet() {
    let storage = seeded();
    assert!(!part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_a", "msg_a", "prt_new"),
        &part("ses_a", "msg_a", "prt_new")
    ));
}

#[test]
fn a_stored_part_is_in_scope_only_for_its_own_session_and_message() {
    let storage = seeded();
    assert!(stored_part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_a", "msg_a", "prt_a")
    ));
    assert!(!stored_part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_b", "msg_a", "prt_a")
    ));
    assert!(!stored_part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_b", "msg_b", "prt_a")
    ));
    assert!(!stored_part_belongs_to(
        &storage,
        DIRECTORY,
        target("ses_a", "msg_a", "prt_missing")
    ));
}
