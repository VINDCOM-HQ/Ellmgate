use serde_json::json;

use super::*;

fn fixture(label: &str) -> (AppState, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-message-pages-{label}-{}",
        crate::id_mint::scratch_token()
    ));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(root.clone()),
    };
    (state, root)
}

fn seed_transcript(state: &AppState, count: usize) -> (String, Vec<String>) {
    let session = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    crate::store::test_support::seed_session(
        &state.storage,
        "",
        &json!({ "id": session, "title": "Paged" }),
    );
    let messages: Vec<String> = (0..count)
        .map(|_| crate::id_mint::mint_string(crate::id_mint::EidKind::Message))
        .collect();
    for id in &messages {
        crate::store::test_support::seed_part(
            &state.storage,
            "",
            &json!({ "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block), "messageId": id, "sessionId": session, "type": "text", "text": id }),
        );
    }
    (session, messages)
}

async fn list(
    state: &AppState,
    session: &str,
    cursor: Option<String>,
    limit: usize,
) -> Page<SessionMessage> {
    let Json(page) = list_messages(
        State(state.clone()),
        Workspace(String::new()),
        Path(session.to_string()),
        V1Query(MessageQuery {
            cursor,
            limit: Some(limit),
        }),
    )
    .await
    .expect("the transcript lists");
    page
}

fn ids(page: &Page<SessionMessage>) -> Vec<String> {
    page.data
        .iter()
        .map(|message| message.id().to_string())
        .collect()
}

#[tokio::test]
async fn the_first_page_is_the_newest_and_the_cursor_walks_back_in_order() {
    let (state, root) = fixture("newest-first");
    let (session, messages) = seed_transcript(&state, 5);

    let newest = list(&state, &session, None, 2).await;
    assert_eq!(ids(&newest), messages[3..5].to_vec());
    let middle = list(&state, &session, newest.next_cursor.clone(), 2).await;
    assert_eq!(ids(&middle), messages[1..3].to_vec());
    let oldest = list(&state, &session, middle.next_cursor.clone(), 2).await;
    assert_eq!(ids(&oldest), messages[0..1].to_vec());
    assert_eq!(oldest.next_cursor, None);

    drop(state);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn an_offset_cursor_is_refused_for_the_transcript() {
    let (state, root) = fixture("offset-refused");
    let (session, _) = seed_transcript(&state, 3);
    let (_, offset) = crate::session::page(vec![1, 2, 3], crate::session::Cursor::default(), 1);
    let refused = list_messages(
        State(state.clone()),
        Workspace(String::new()),
        Path(session),
        V1Query(MessageQuery {
            cursor: offset,
            limit: Some(1),
        }),
    )
    .await;
    assert!(refused.is_err());
    drop(state);
    let _ = std::fs::remove_dir_all(root);
}
