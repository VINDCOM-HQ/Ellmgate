use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::session::{ForkSessionRequest, UpdateSessionRequest};
use serde_json::{Value, json};

use super::*;
use crate::session::remove_session;

fn fixture(label: &str) -> (AppState, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-session-handlers-{label}-{}",
        crate::id_mint::scratch_token()
    ));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(root.clone()),
    };
    (state, root)
}

async fn json_body(response: Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

fn here() -> Workspace {
    Workspace(String::new())
}

#[test]
fn forked_titles_count_up() {
    assert_eq!(forked_title("Plan"), "Plan (fork #1)");
    assert_eq!(forked_title("Plan (fork #1)"), "Plan (fork #2)");
    assert_eq!(forked_title("Plan (fork #x)"), "Plan (fork #x) (fork #1)");
}

#[test]
fn a_quoted_git_path_is_unquoted() {
    assert_eq!(paging::unquote_for_test("\"a\\tb\""), "a\tb");
    assert_eq!(paging::unquote_for_test("\"caf\\303\\251\""), "café");
    assert_eq!(paging::unquote_for_test("plain"), "plain");
}

#[test]
fn a_cursor_round_trips_and_a_forged_one_is_refused() {
    let (first, next) = page(vec![1, 2, 3], Cursor::default(), 2);
    assert_eq!(first, vec![1, 2]);
    let cursor = Cursor::decode(next.as_deref()).expect("the cursor decodes");
    let (rest, done) = page(vec![1, 2, 3], cursor, 2);
    assert_eq!(rest, vec![3]);
    assert_eq!(done, None);
    assert!(Cursor::decode(Some("not base64 !")).is_err());
}

#[test]
fn a_newest_first_page_walks_back_to_the_oldest_page() {
    let items = vec![1, 2, 3, 4, 5];
    let (newest, older) = page_newest_first(items.clone(), OlderCursor::default(), 2);
    assert_eq!(newest, vec![4, 5]);
    let cursor = OlderCursor::decode(older.as_deref()).expect("the cursor decodes");
    let (middle, older) = page_newest_first(items.clone(), cursor, 2);
    assert_eq!(middle, vec![2, 3]);
    let cursor = OlderCursor::decode(older.as_deref()).expect("the cursor decodes");
    let (oldest, done) = page_newest_first(items, cursor, 2);
    assert_eq!(oldest, vec![1]);
    assert_eq!(done, None);
}

#[test]
fn an_older_page_stays_put_when_newer_items_arrive() {
    let (_, older) = page_newest_first(vec![1, 2, 3, 4], OlderCursor::default(), 2);
    let cursor = OlderCursor::decode(older.as_deref()).expect("the cursor decodes");
    let (page, _) = page_newest_first(vec![1, 2, 3, 4, 5, 6], cursor, 2);
    assert_eq!(page, vec![1, 2]);
}

#[test]
fn a_short_transcript_is_one_page_and_an_empty_one_has_no_cursor() {
    assert_eq!(
        page_newest_first(vec![1, 2], OlderCursor::default(), 5),
        (vec![1, 2], None)
    );
    assert_eq!(
        page_newest_first(Vec::<u8>::new(), OlderCursor::default(), 5),
        (Vec::new(), None)
    );
}

#[test]
fn offset_and_older_cursors_are_not_interchangeable() {
    let (_, offset) = page(vec![1, 2, 3], Cursor::default(), 1);
    assert!(OlderCursor::decode(offset.as_deref()).is_err());
    let (_, older) = page_newest_first(vec![1, 2, 3], OlderCursor::default(), 1);
    assert!(Cursor::decode(older.as_deref()).is_err());
    assert!(OlderCursor::decode(Some("not base64 !")).is_err());
}

#[tokio::test]
async fn fork_copies_the_transcript_before_the_cutoff_by_order() {
    let (state, root) = fixture("fork");
    let support = &state.storage;
    let source = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    crate::store::test_support::seed_session(
        support,
        "",
        &json!({ "id": source, "title": "Plan" }),
    );
    let minted: Vec<String> = (0..3)
        .map(|_| crate::id_mint::mint_string(crate::id_mint::EidKind::Message))
        .collect();
    let written = [&minted[2], &minted[0], &minted[1]];
    for id in written {
        crate::store::test_support::seed_part(
            support,
            "",
            &json!({ "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block), "messageId": id, "sessionId": source, "type": "text", "text": id }),
        );
    }
    let response = fork_session(
        State(state.clone()),
        here(),
        Path(source.clone()),
        OptionalJson(Some(ForkSessionRequest {
            message_id: Some(minted[1].clone()),
        })),
    )
    .await
    .into_response();
    assert_eq!(response.status(), StatusCode::CREATED);
    let forked = json_body(response).await;
    assert_eq!(forked["data"]["title"], "Plan (fork #1)");
    let forked_id = forked["data"]["id"].as_str().unwrap_or_default();
    let copied = crate::session::assemble_messages(&state, "", forked_id);
    let texts: Vec<&str> = copied
        .iter()
        .map(|entry| entry["parts"][0]["text"].as_str().unwrap_or_default())
        .collect();
    assert_eq!(texts, vec![minted[2].as_str(), minted[0].as_str()]);
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn a_stale_session_update_is_a_conflict_not_a_lost_write() {
    let (state, root) = fixture("conflict");
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    crate::store::test_support::seed_session(
        &state.storage,
        "",
        &json!({ "id": id, "title": "one" }),
    );
    let repository = crate::store::test_support::repo(&state.storage);
    let workspace = crate::store::workspace_of("");
    let read = repository
        .session(&workspace, &id)
        .ok()
        .flatten()
        .expect("seeded");
    let response = update_session(
        State(state.clone()),
        here(),
        Path(id.clone()),
        V1Json(UpdateSessionRequest {
            title: Some(String::from("two")),
            archived_at: None,
        }),
    )
    .await
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let stale = repository.replace_session(&workspace, &id, read.rv, &read.record);
    let error = crate::api_errors::ApiError::from(stale.expect_err("stale"));
    assert_eq!(error.code(), crate::api_errors::ErrorCode::Conflict);
    let response = error.into_response();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(response).await["error"]["code"], "conflict");
    assert_eq!(
        repository
            .session(&workspace, &id)
            .ok()
            .flatten()
            .map(|current| current.record["title"].clone()),
        Some(json!("two"))
    );
    drop(repository);
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn deleting_a_session_from_another_workspace_removes_nothing() {
    let (state, root) = fixture("scoped-delete");
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    crate::store::test_support::seed_session(&state.storage, "", &json!({ "id": id }));
    remove_session(&state, "", "ws_elsewhere", &id);
    assert!(crate::store::test_support::session(&state.storage, "", &id).is_some());
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test(flavor = "current_thread")]
async fn recoverable_sessions_are_listed_without_blocking_the_runtime() {
    const ROOT: &str = "0123456789abcdef0123456789abcdef01234567";
    let (state, root) = fixture("recoverable-off-runtime");
    let repo = root.join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap_or_else(|error| panic!("{error}"));
    let git = crate::fake_git::FakeGit::gated(&root, ROOT);
    let _scope = crate::tools::trusted_program::GitProgramScope::enter(git.program());
    let query = SessionQuery {
        recoverable: Some(true),
        ..SessionQuery::default()
    };
    let listed = git
        .released_while_pending(list_sessions(
            State(state),
            Workspace(repo.to_string_lossy().into_owned()),
            V1Query(query),
        ))
        .await;
    assert!(git.served() >= 1);
    let axum::Json(page) = listed.unwrap_or_else(|error| panic!("{error:?}"));
    assert!(page.data.is_empty());
    assert_eq!(page.next_cursor, None);
    let _ = std::fs::remove_dir_all(root);
}
