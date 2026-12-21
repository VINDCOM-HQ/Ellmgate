use serde_json::json;

use super::label::{
    IDENTITY_FIELD, LABEL_FIELD, SOURCE_FIELD, active, approved_for_session, delegated_text,
    labelled, remember_approval, text, within_script, within_sub_agent,
};

#[tokio::test]
async fn an_ask_made_inside_a_trigger_action_carries_its_label() {
    assert!(!active());
    assert_eq!(labelled(json!({ "id": "a" })), json!({ "id": "a" }));
    let label = text("lint", "before_finish");
    assert_eq!(label, "Harness check `lint` after `before_finish`");
    let inside = within_script(
        ("lint", "before_finish"),
        String::from("x@1:lint:d"),
        async { (active(), labelled(json!({ "id": "a" }))) },
    )
    .await;
    assert_eq!(
        inside,
        (
            true,
            json!({
                "id": "a",
                LABEL_FIELD: label,
                SOURCE_FIELD: { "kind": "script", "name": "lint", "event": "before_finish" },
                IDENTITY_FIELD: "x@1:lint:d",
            })
        )
    );
    let reviewer =
        within_sub_agent("code-review", "file_changed", async { labelled(json!({})) }).await;
    assert_eq!(
        reviewer[SOURCE_FIELD],
        json!({ "kind": "subAgent", "name": "code-review", "event": "file_changed" })
    );
    assert!(reviewer.get(IDENTITY_FIELD).is_none());
    assert!(!active());
}

#[test]
fn a_reviewer_label_says_it_is_a_sub_agent_not_the_check() {
    let label = delegated_text("code-review", "before_finish");
    assert_eq!(
        label,
        "Sub-agent `code-review` started by a harness check after `before_finish`"
    );
    assert!(!label.starts_with("Harness check"));
}

fn rules(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| (*name).to_string()).collect()
}

async fn approved_in(identity: &str, session: &str, asking: &[String]) -> bool {
    within_script(("x", "before_finish"), identity.to_string(), async {
        approved_for_session(session, asking)
    })
    .await
}

#[tokio::test]
async fn a_session_approval_follows_the_script_identity() {
    let session = format!("ses_identity_{}", crate::id_mint::scratch_token());
    let identity = "checker@1:lint:aaaa";
    let bash_ask = rules(&["policy:bash:ask"]);
    let info = within_script(("x", "before_finish"), identity.to_string(), async {
        labelled(json!({ "id": "ask" }))
    })
    .await;
    assert_eq!(info[IDENTITY_FIELD], identity);
    assert!(!approved_in(identity, &session, &bash_ask).await);
    remember_approval(&session, &info, &bash_ask);
    assert!(approved_in(identity, &session, &bash_ask).await);
    assert!(!approved_in("checker@1:lint:bbbb", &session, &bash_ask).await);
    assert!(!approved_for_session(&session, &bash_ask));
    crate::permission::approvals::revoke_session(&session);
}

#[tokio::test]
async fn a_script_approval_answers_only_the_layer_rules_it_was_given_for() {
    let session = format!("ses_layers_{}", crate::id_mint::scratch_token());
    let identity = "checker@1:lint:aaaa";
    let info = within_script(("x", "before_finish"), identity.to_string(), async {
        labelled(json!({ "id": "ask" }))
    })
    .await;
    remember_approval(&session, &info, &rules(&["persona:bash:ask"]));
    assert!(approved_in(identity, &session, &rules(&["persona:bash:ask"])).await);
    assert!(!approved_in(identity, &session, &rules(&["policy:webfetch:ask"])).await);
    assert!(
        !approved_in(
            identity,
            &session,
            &rules(&["persona:bash:ask", "ceiling:bash:ask"])
        )
        .await
    );
    assert!(!approved_in(identity, &session, &[]).await);
    crate::permission::approvals::revoke_session(&session);
}
