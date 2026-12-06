use ellmgate_engine_store::SessionOrigin;

use super::*;

fn state() -> (AppState, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-checkpoint-{}",
        crate::id_mint::scratch_token()
    ));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(root.clone()),
    };
    (state, root)
}

#[test]
fn checkpoint_metadata_round_trips_through_protected_storage() {
    let (state, root) = state();
    let repository = state.storage.repository().unwrap();
    let workspace = crate::store::workspace_of("");
    repository
        .create_session(&workspace, &json!({ "id": "ses_1" }), SessionOrigin::Local)
        .unwrap();
    let record = json!({"id":"chk_1","sessionId":"ses_1","hash":"abc","messageId":"msg_1","name":"private checkpoint","time":{"created":1}});
    repository.add_checkpoint(&workspace, &record).unwrap();
    assert_eq!(load(&state, "", "ses_1"), vec![record]);
    assert!(!remove(&state, "", "ses_other", "chk_1"));
    assert!(remove(&state, "", "ses_1", "chk_1"));
    assert!(load(&state, "", "ses_1").is_empty());
    assert!(
        repository
            .add_checkpoint(
                &workspace,
                &json!({"id":"../escape","sessionId":"ses_1","hash":"abc","messageId":"msg_1","name":"x","time":{"created":1}})
            )
            .is_err()
    );
    let raw = std::fs::read(root.join("local").join("ellmgate.db")).unwrap();
    assert!(
        !raw.windows(18)
            .any(|window| window == b"private checkpoint")
    );
    drop(repository);
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_checkpoint_needs_an_existing_session() {
    let (state, root) = state();
    let repository = state.storage.repository().unwrap();
    let record = json!({"id":"chk_1","sessionId":"ses_missing","hash":"abc","messageId":"msg_1","name":"cp","time":{"created":1}});
    assert!(
        repository
            .add_checkpoint(&crate::store::workspace_of(""), &record)
            .is_err_and(|error| error.code() == "not_found")
    );
    drop(repository);
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn is_valid_requires_all_fields() {
    assert!(is_valid(&json!({
        "id": "chk_1", "sessionId": "ses_1", "hash": "abc",
        "messageId": "msg_1", "name": "cp", "time": {"created": 1}
    })));
    assert!(!is_valid(&json!({ "id": "chk_1" })));
    assert!(!is_valid(&json!({
        "id": "chk_1", "sessionId": "ses_1", "hash": "abc",
        "messageId": "msg_1", "name": "cp"
    })));
}
