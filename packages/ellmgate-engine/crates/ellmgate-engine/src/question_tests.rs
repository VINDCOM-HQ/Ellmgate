use serde_json::json;

use crate::harness_triggers::label;

async fn pending_for(session_id: &str) -> serde_json::Value {
    for _ in 0..1000 {
        if let Some(found) = super::list()
            .into_iter()
            .find(|info| info["sessionId"] == session_id)
        {
            return found;
        }
        tokio::task::yield_now().await;
    }
    panic!("the question for {session_id} was never listed");
}

#[tokio::test]
async fn a_question_asked_inside_a_harness_check_carries_the_check_label() {
    let session_id = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    let text = label::delegated_text("code-review", "file_changed");
    let asking = tokio::spawn({
        let session_id = session_id.clone();
        async move {
            label::within_sub_agent("code-review", "file_changed", async {
                super::ask(
                    "/question-label",
                    &session_id,
                    json!([{ "question": "Which folder?", "header": "Folder", "options": [] }]),
                    None,
                )
                .await
            })
            .await
        }
    });
    let info = pending_for(&session_id).await;
    assert_eq!(info[label::LABEL_FIELD], text);
    assert_eq!(
        info[label::SOURCE_FIELD],
        json!({ "kind": label::SUB_AGENT_KIND, "name": "code-review", "event": "file_changed" })
    );
    let id = info["id"].as_str().unwrap_or_default().to_string();
    assert!(super::reject_registry(&id));
    assert!(matches!(
        asking.await.expect("the ask ends"),
        super::Outcome::Rejected
    ));
}

#[tokio::test]
async fn a_question_asked_outside_a_harness_check_has_no_check_label() {
    let session_id = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    let asking = tokio::spawn({
        let session_id = session_id.clone();
        async move {
            super::ask(
                "/question-label",
                &session_id,
                json!([{ "question": "Which folder?", "header": "Folder", "options": [] }]),
                None,
            )
            .await
        }
    });
    let info = pending_for(&session_id).await;
    assert!(info.get(label::LABEL_FIELD).is_none());
    let id = info["id"].as_str().unwrap_or_default().to_string();
    assert!(super::reject_registry(&id));
    let _ = asking.await;
}
