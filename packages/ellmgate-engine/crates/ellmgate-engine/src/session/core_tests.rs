use serde_json::{Value, json};

use super::*;

mod fallback_title {
    use super::*;

    fn nanos() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }

    fn test_state(nonce: u128) -> AppState {
        AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(
                std::env::temp_dir().join(format!("ellmgate-fallback-title-test-{nonce}")),
            ),
        }
    }

    fn text_part(text: &str) -> Value {
        json!({ "type": "text", "text": text })
    }

    fn synthetic_text_part(text: &str) -> Value {
        json!({ "type": "text", "text": text, "synthetic": true })
    }

    fn user_message(parts: Vec<Value>) -> Value {
        json!({ "info": { "role": "user" }, "parts": parts })
    }

    fn assistant_message(parts: Vec<Value>) -> Value {
        json!({ "info": { "role": "assistant" }, "parts": parts })
    }

    #[test]
    fn is_default_title_matches_exactly_the_shape_create_session_assigns() {
        assert!(is_default_title("New session - 2026-08-10T12:34:56.789Z"));
        assert!(is_default_title("Child session - 2026-08-10T12:34:56.789Z"));
    }

    #[test]
    fn is_default_title_rejects_anything_a_user_or_fallback_title_would_produce() {
        for title in [
            "New session",
            "New session - not-a-real-timestamp",
            "Fix the login bug",
            "",
            "New session - 2026-08-10T12:34:56.789Z and then some",
        ] {
            assert!(
                !is_default_title(title),
                "{title:?} should not be treated as a default title"
            );
        }
    }

    #[test]
    fn first_line_subject_takes_the_first_line_and_truncates_at_fifty_chars() {
        assert_eq!(
            first_line_subject(&[text_part("Fix the login bug\nmore detail")]),
            "Fix the login bug"
        );
        let long = "a".repeat(80);
        let got = first_line_subject(&[text_part(&long)]);
        assert_eq!(got.chars().count(), 50);
        assert!(got.ends_with("..."));
    }

    #[test]
    fn first_line_subject_skips_synthetic_parts_and_uses_the_first_real_one() {
        assert_eq!(
            first_line_subject(&[
                synthetic_text_part("greeting boilerplate"),
                text_part("real question")
            ]),
            "real question"
        );
    }

    #[test]
    fn first_line_subject_is_empty_when_there_is_no_usable_text() {
        assert_eq!(
            first_line_subject(&[synthetic_text_part("only synthetic")]),
            ""
        );
        assert_eq!(first_line_subject(&[json!({ "type": "image" })]), "");
        assert_eq!(first_line_subject(&[]), "");
    }

    #[test]
    fn is_real_user_message_excludes_all_synthetic_and_empty_parts_and_non_user_roles() {
        assert!(is_real_user_message(&user_message(vec![text_part("hi")])));
        assert!(!is_real_user_message(&user_message(vec![
            synthetic_text_part("hi")
        ])));
        assert!(
            !is_real_user_message(&user_message(vec![])),
            "empty parts must count as all-synthetic, matching JS .every() on []"
        );
        assert!(!is_real_user_message(&assistant_message(vec![text_part(
            "hi"
        )])));
    }

    fn seed_session(
        state: &AppState,
        directory: &str,
        session_id: &str,
        title: &str,
        parent_id: Option<&str>,
    ) {
        let mut session = json!({ "id": session_id, "title": title });
        if let Some(parent) = parent_id
            && let Value::Object(map) = &mut session
        {
            map.insert(String::from("parentId"), json!(parent));
            crate::store::test_support::ensure_session(&state.storage, directory, parent);
        }
        crate::store::test_support::seed_session(&state.storage, directory, &session);
    }

    fn read_title(state: &AppState, directory: &str, session_id: &str) -> String {
        crate::store::test_support::session(&state.storage, directory, session_id)
            .and_then(|s| s.get("title").and_then(Value::as_str).map(String::from))
            .unwrap_or_default()
    }

    #[test]
    fn a_default_titled_session_gets_the_first_real_message_as_its_title() {
        let nonce = nanos();
        let state = test_state(nonce);
        let directory = format!("/tmp/ellmgate-fallback-title-dir-{nonce}");
        let session_id = format!("session-fallback-title-{nonce}");
        seed_session(
            &state,
            &directory,
            &session_id,
            "New session - 2026-08-10T12:34:56.789Z",
            None,
        );

        let history = vec![user_message(vec![text_part(
            "Fix the login bug\nmore detail",
        )])];
        ensure_fallback_title(&state, &directory, &session_id, &history);

        assert_eq!(
            read_title(&state, &directory, &session_id),
            "Fix the login bug"
        );
    }

    #[test]
    fn a_session_with_a_non_default_title_is_left_untouched() {
        let nonce = nanos();
        let state = test_state(nonce);
        let directory = format!("/tmp/ellmgate-fallback-title-dir-{nonce}");
        let session_id = format!("session-fallback-title-{nonce}");
        seed_session(
            &state,
            &directory,
            &session_id,
            "Already renamed by the user",
            None,
        );

        let history = vec![user_message(vec![text_part("Fix the login bug")])];
        ensure_fallback_title(&state, &directory, &session_id, &history);

        assert_eq!(
            read_title(&state, &directory, &session_id),
            "Already renamed by the user"
        );
    }

    #[test]
    fn a_child_session_is_left_untouched_even_with_a_default_title() {
        let nonce = nanos();
        let state = test_state(nonce);
        let directory = format!("/tmp/ellmgate-fallback-title-dir-{nonce}");
        let session_id = format!("session-fallback-title-{nonce}");
        seed_session(
            &state,
            &directory,
            &session_id,
            "Child session - 2026-08-10T12:34:56.789Z",
            Some("parent-session"),
        );

        let history = vec![user_message(vec![text_part("Fix the login bug")])];
        ensure_fallback_title(&state, &directory, &session_id, &history);

        assert_eq!(
            read_title(&state, &directory, &session_id),
            "Child session - 2026-08-10T12:34:56.789Z"
        );
    }

    #[test]
    fn a_second_real_user_turn_does_not_overwrite_the_already_assigned_title() {
        let nonce = nanos();
        let state = test_state(nonce);
        let directory = format!("/tmp/ellmgate-fallback-title-dir-{nonce}");
        let session_id = format!("session-fallback-title-{nonce}");
        seed_session(
            &state,
            &directory,
            &session_id,
            "New session - 2026-08-10T12:34:56.789Z",
            None,
        );

        let first_turn = vec![user_message(vec![text_part("Fix the login bug")])];
        ensure_fallback_title(&state, &directory, &session_id, &first_turn);
        assert_eq!(
            read_title(&state, &directory, &session_id),
            "Fix the login bug"
        );

        let second_turn = vec![
            user_message(vec![text_part("Fix the login bug")]),
            assistant_message(vec![text_part("Here's the fix")]),
            user_message(vec![text_part("Now also fix the signup flow")]),
        ];
        ensure_fallback_title(&state, &directory, &session_id, &second_turn);
        assert_eq!(
            read_title(&state, &directory, &session_id),
            "Fix the login bug",
            "a title already set by the first turn must never be overwritten by a later one"
        );
    }
}

mod compacting {
    use super::*;

    fn fixture(label: &str) -> (AppState, String, String) {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let state = AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(
                std::env::temp_dir().join(format!("ellmgate-compacting-{label}-{nonce}")),
            ),
        };
        let directory = format!("/tmp/ellmgate-compacting-dir-{label}-{nonce}");
        let session_id = format!("ses_compacting_{label}_{nonce}");
        crate::store::test_support::seed_session(
            &state.storage,
            &directory,
            &json!({ "id": session_id, "slug": "s", "directory": directory, "title": "T", "version": "1", "time": { "created": 1, "updated": 2 } }),
        );
        (state, directory, session_id)
    }

    fn stored(state: &AppState, directory: &str, session_id: &str) -> Value {
        crate::store::test_support::session(&state.storage, directory, session_id)
            .unwrap_or(Value::Null)
    }

    fn updates(
        receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
        session_id: &str,
    ) -> Vec<Value> {
        let mut found = Vec::new();
        while let Ok(event) = receiver.try_recv() {
            if event.payload["type"] == "session.changed"
                && event.payload["properties"]["info"]["id"] == session_id
            {
                found.push(event.payload["properties"]["info"].clone());
            }
        }
        found
    }

    #[test]
    fn set_compacting_writes_and_clears_the_timestamp_and_publishes_each_change() {
        let (state, directory, session_id) = fixture("set");
        let mut events = crate::event_hub::subscribe();
        set_compacting(&state, &directory, &session_id, Some(1234));
        assert_eq!(
            stored(&state, &directory, &session_id)["time"]["compacting"],
            1234
        );
        assert_eq!(
            stored(&state, &directory, &session_id)["time"]["created"],
            1
        );
        set_compacting(&state, &directory, &session_id, None);
        assert!(
            stored(&state, &directory, &session_id)["time"]
                .get("compacting")
                .is_none()
        );
        let seen = updates(&mut events, &session_id);
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0]["time"]["compacting"], 1234);
        assert!(seen[1]["time"].get("compacting").is_none());
    }

    #[test]
    fn clearing_a_session_that_is_not_compacting_publishes_nothing() {
        let (state, directory, session_id) = fixture("noop");
        let mut events = crate::event_hub::subscribe();
        set_compacting(&state, &directory, &session_id, None);
        set_status(&directory, &session_id, "idle");
        assert!(updates(&mut events, &session_id).is_empty());
    }

    #[test]
    fn going_idle_clears_a_compacting_marker_left_behind() {
        let (state, directory, session_id) = fixture("idle");
        set_compacting(&state, &directory, &session_id, Some(99));
        let mut events = crate::event_hub::subscribe();
        set_status(&directory, &session_id, "idle");
        assert!(
            stored(&state, &directory, &session_id)["time"]
                .get("compacting")
                .is_none()
        );
        let seen = updates(&mut events, &session_id);
        assert_eq!(seen.len(), 1);
        assert!(seen[0]["time"].get("compacting").is_none());
    }

    fn persist_marker_without_registry(state: &AppState, directory: &str, session_id: &str) {
        let mut session = stored(state, directory, session_id);
        session["time"]["compacting"] = json!(4321);
        crate::store::test_support::seed_session(&state.storage, directory, &session);
    }

    #[test]
    fn going_idle_clears_a_persisted_marker_the_registry_no_longer_knows_after_a_restart() {
        let (state, directory, session_id) = fixture("restart");
        persist_marker_without_registry(&state, &directory, &session_id);
        let mut events = crate::event_hub::subscribe();
        set_idle(&state, &directory, &session_id);
        assert!(
            stored(&state, &directory, &session_id)["time"]
                .get("compacting")
                .is_none()
        );
        assert_eq!(
            stored(&state, &directory, &session_id)["time"]["created"],
            1
        );
        let seen = updates(&mut events, &session_id);
        assert_eq!(seen.len(), 1);
        assert!(seen[0]["time"].get("compacting").is_none());
    }

    #[test]
    fn the_startup_sweep_clears_every_stale_marker_and_leaves_other_sessions_alone() {
        let (state, directory, session_id) = fixture("sweep");
        persist_marker_without_registry(&state, &directory, &session_id);
        let untouched = json!({ "id": "ses_plain", "time": { "created": 5, "updated": 6 } });
        crate::store::test_support::seed_session(&state.storage, &directory, &untouched);
        assert_eq!(clear_stale_compacting_markers(&state.storage).unwrap(), 1);
        let swept = stored(&state, &directory, &session_id);
        assert!(swept["time"].get("compacting").is_none());
        assert_eq!(swept["time"]["updated"], 2);
        let plain = stored(&state, &directory, "ses_plain");
        assert_eq!(plain["time"], untouched["time"]);
        assert!(plain["time"].get("compacting").is_none());
        assert_eq!(clear_stale_compacting_markers(&state.storage).unwrap(), 0);
    }
}

#[test]
fn session_deletion_removes_the_session_its_children_and_every_dependent_record() {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-session-delete-{}",
        crate::id_mint::scratch_token()
    ));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(root.clone()),
    };
    let support =
        |record: Value| crate::store::test_support::seed_session(&state.storage, "", &record);
    support(json!({ "id": "ses_1" }));
    support(json!({ "id": "ses_child", "parentId": "ses_1" }));
    support(json!({ "id": "ses_keep" }));
    crate::store::test_support::seed_part(
        &state.storage,
        "",
        &json!({ "id": "part_1", "messageId": "msg_1", "sessionId": "ses_1", "type": "text", "text": "sensitive" }),
    );
    let repository = crate::store::test_support::repo(&state.storage);
    let workspace = crate::store::workspace_of("");
    repository
        .set_todo(&workspace, "ses_1", &json!([{ "content": "x" }]))
        .unwrap();
    repository
        .set_diff(&workspace, "ses_1", &json!([]))
        .unwrap();
    repository
        .add_checkpoint(
            &workspace,
            &json!({ "id": "chk_1", "sessionId": "ses_1", "messageId": "msg_1", "hash": "abc", "name": "n", "time": { "created": 1 } }),
        )
        .unwrap();
    remove_session(&state, "", &workspace, "ses_1");
    assert!(repository.session(&workspace, "ses_1").unwrap().is_none());
    assert!(
        repository
            .session(&workspace, "ses_child")
            .unwrap()
            .is_none()
    );
    assert!(
        repository
            .session(&workspace, "ses_keep")
            .unwrap()
            .is_some()
    );
    assert!(repository.part(&workspace, "part_1").unwrap().is_none());
    assert!(repository.todo(&workspace, "ses_1").unwrap().is_none());
    assert!(repository.diff(&workspace, "ses_1").unwrap().is_none());
    assert!(
        repository
            .checkpoints(&workspace, "ses_1")
            .unwrap()
            .is_empty()
    );
    drop(repository);
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn session_deletion_forgets_the_policy_block_and_elevated_state_of_the_whole_tree() {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-session-forget-{}",
        crate::id_mint::scratch_token()
    ));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(root.clone()),
    };
    let parent = "ses_forget_tree_parent";
    let child = "ses_forget_tree_child";
    crate::store::test_support::seed_session(&state.storage, "", &json!({ "id": parent }));
    crate::store::test_support::seed_session(
        &state.storage,
        "",
        &json!({ "id": child, "parentId": parent }),
    );
    for id in [parent, child] {
        crate::policy_block::seed_for_test(id);
        crate::elevated_execution::mark_announced_for_test(id);
    }
    let workspace = crate::store::workspace_of("");
    remove_session(&state, "", &workspace, parent);
    for id in [parent, child] {
        assert!(!crate::policy_block::holds_state_for_test(id), "{id}");
        assert!(!crate::elevated_execution::announced_for_test(id), "{id}");
    }
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn streamed_part_updates_are_written_at_most_every_hundred_milliseconds_and_always_at_the_end() {
    let part = json!({ "id": format!("bk_stream_{}", crate::id_mint::scratch_token()) });
    assert!(persist_now(&part, true));
    assert!(!persist_now(&part, true));
    assert!(persist_now(&part, false));
    assert!(persist_now(&part, true));
    std::thread::sleep(STREAMED_WRITE_INTERVAL);
    assert!(persist_now(&part, true));
}
