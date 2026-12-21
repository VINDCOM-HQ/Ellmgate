use std::sync::Arc;

use secrecy::SecretString;
use serde_json::json;
use uuid::Uuid;

use super::{StoredTurnParameters, TurnOrigin};
use crate::auth::AuthedUser;
use crate::crypto::RootKek;
use crate::ids::{TenantId, UserId};
use crate::providers::ReasoningEffort;
use crate::routes::compat::parse_native_turn;

fn session() -> Uuid {
    Uuid::parse_str("0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d").unwrap_or_default()
}

fn persona() -> Uuid {
    Uuid::parse_str("0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0e").unwrap_or_default()
}

fn kek() -> Arc<RootKek> {
    Arc::new(
        RootKek::from_secret(&SecretString::from("t".repeat(32)))
            .unwrap_or_else(|error| panic!("{error}")),
    )
}

fn full_turn() -> super::ChatCompletionBody {
    parse_native_turn(
        session(),
        json!({
            "model": "gpt-5",
            "providerId": "openai",
            "personaId": persona().to_string(),
            "personaName": "build",
            "messages": [{ "role": "user", "content": "Summarise the release" }],
            "temperature": 0.25,
            "topP": 0.5,
            "maxTokens": 900,
            "reasoningEffort": "high",
            "skillNames": ["release-notes"],
            "mcpNames": ["github"],
            "declarativePluginNames": ["jira"],
            "systemOverride": "be terse",
            "toolPreferences": { "web_search": false }
        }),
    )
    .unwrap_or_else(|error| panic!("{error:?}"))
}

fn minimal_turn() -> super::ChatCompletionBody {
    parse_native_turn(
        session(),
        json!({
            "model": "gpt-5",
            "messages": [{ "role": "user", "content": "hi" }]
        }),
    )
    .unwrap_or_else(|error| panic!("{error:?}"))
}

#[test]
fn stored_parameters_capture_every_native_turn_parameter() {
    let stored = StoredTurnParameters::from_body(&full_turn());
    assert_eq!(stored.model, "gpt-5");
    assert_eq!(stored.provider_id.as_deref(), Some("openai"));
    assert_eq!(stored.temperature, Some(0.25));
    assert_eq!(stored.top_p, Some(0.5));
    assert_eq!(stored.max_tokens, Some(900));
    assert_eq!(stored.reasoning_effort, Some(ReasoningEffort::High));
    assert_eq!(stored.persona_id, Some(persona()));
    assert_eq!(stored.persona_name.as_deref(), Some("build"));
    assert_eq!(stored.skill_names, vec!["release-notes".to_string()]);
    assert_eq!(stored.mcp_names, vec!["github".to_string()]);
    assert_eq!(stored.declarative_plugin_names, vec!["jira".to_string()]);
    assert_eq!(stored.system_override.as_deref(), Some("be terse"));
    assert_eq!(stored.tool_preferences.get("web_search"), Some(&false));
}

#[test]
fn a_replay_reuses_the_original_parameters() {
    let replayed = StoredTurnParameters::from_body(&full_turn()).replay_body(session(), None);
    assert_eq!(replayed.session_id, session());
    assert_eq!(replayed.model, "gpt-5");
    assert_eq!(replayed.provider_id.as_deref(), Some("openai"));
    assert_eq!(replayed.temperature, Some(0.25));
    assert_eq!(replayed.top_p, Some(0.5));
    assert_eq!(replayed.max_tokens, Some(900));
    assert_eq!(replayed.reasoning_effort, Some(ReasoningEffort::High));
    assert_eq!(replayed.persona_id, Some(persona()));
    assert_eq!(replayed.persona_name.as_deref(), Some("build"));
    assert_eq!(replayed.skill_names, vec!["release-notes".to_string()]);
    assert_eq!(replayed.mcp_names, vec!["github".to_string()]);
    assert_eq!(replayed.declarative_plugin_names, vec!["jira".to_string()]);
    assert_eq!(replayed.system_override.as_deref(), Some("be terse"));
    assert_eq!(replayed.tool_preferences.get("web_search"), Some(&false));
    assert!(replayed.messages.is_empty());
    assert!(replayed.attachments.is_empty());
    assert!(replayed.tools.is_none());
    assert!(replayed.tool_choice.is_none());
}

#[test]
fn a_replay_of_a_turn_without_an_effort_keeps_the_model_default() {
    let replayed = StoredTurnParameters::from_body(&minimal_turn()).replay_body(session(), None);
    assert_eq!(replayed.reasoning_effort, None);
    assert_eq!(replayed.temperature, None);
    assert_eq!(replayed.max_tokens, None);
}

#[test]
fn a_model_override_replaces_the_model_and_drops_the_original_provider() {
    let replayed = StoredTurnParameters::from_body(&full_turn())
        .replay_body(session(), Some("claude-sonnet".to_string()));
    assert_eq!(replayed.model, "claude-sonnet");
    assert_eq!(replayed.provider_id, None);
    assert_eq!(replayed.reasoning_effort, Some(ReasoningEffort::High));
    assert_eq!(replayed.persona_name.as_deref(), Some("build"));
}

#[test]
fn sealed_parameters_open_only_for_their_owner() {
    let kek = kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let other = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let stored = StoredTurnParameters::from_body(&full_turn());
    let sealed = stored
        .seal(&kek, &owner)
        .unwrap_or_else(|error| panic!("{error:?}"));
    let opened = StoredTurnParameters::open_for_owner(
        &kek,
        owner.tenant(),
        owner.user(),
        &sealed.ciphertext,
        &sealed.nonce,
    )
    .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(opened, stored);
    assert!(
        StoredTurnParameters::open_for_owner(
            &kek,
            other.tenant(),
            other.user(),
            &sealed.ciphertext,
            &sealed.nonce
        )
        .is_err()
    );
    let mut tampered = sealed.ciphertext.clone();
    tampered[0] ^= 1;
    assert!(
        StoredTurnParameters::open_for_owner(
            &kek,
            owner.tenant(),
            owner.user(),
            &tampered,
            &sealed.nonce
        )
        .is_err()
    );
    assert!(
        StoredTurnParameters::open_for_owner(
            &kek,
            owner.tenant(),
            owner.user(),
            &sealed.ciphertext,
            &[0_u8; 3]
        )
        .is_err()
    );
}

#[test]
fn sealed_parameters_are_not_plain_text() {
    let kek = kek();
    let owner = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let sealed = StoredTurnParameters::from_body(&full_turn())
        .seal(&kek, &owner)
        .unwrap_or_else(|error| panic!("{error:?}"));
    let text = String::from_utf8_lossy(&sealed.ciphertext);
    assert!(!text.contains("be terse"));
    assert!(!text.contains("release-notes"));
}

#[test]
fn stored_parameters_refuse_unknown_fields() {
    let parsed: Result<StoredTurnParameters, _> =
        serde_json::from_value(json!({ "model": "gpt-5", "stream": true }));
    assert!(parsed.is_err());
}

#[test]
fn only_a_fresh_turn_persists_a_new_user_message_under_the_active_leaf() {
    let user = Uuid::new_v4();
    let parent = Uuid::new_v4();
    assert!(TurnOrigin::Fresh.is_fresh());
    assert_eq!(TurnOrigin::Fresh.replayed_user_message(), None);
    let retry = TurnOrigin::Retry {
        user_message_id: user,
    };
    assert!(!retry.is_fresh());
    assert_eq!(retry.replayed_user_message(), Some(user));
    let edit = TurnOrigin::Edit {
        parent_id: Some(parent),
        content: "again".to_string(),
    };
    assert!(!edit.is_fresh());
    assert_eq!(edit.replayed_user_message(), None);
}

fn handler_body(marker: &str) -> &'static str {
    include_str!("handlers.rs")
        .split(marker)
        .nth(1)
        .and_then(|rest| rest.split("\npub(crate) async fn ").next())
        .unwrap_or_else(|| panic!("{marker}"))
}

#[test]
fn retry_and_edit_replay_the_stored_parameters_through_the_shared_preparation() {
    for marker in [
        "pub(crate) async fn post_retry(",
        "pub(crate) async fn post_edit(",
    ] {
        let body = handler_body(marker);
        assert!(body.contains("load_turn_parameters("), "{marker}");
        assert!(body.contains("replay_turn("), "{marker}");
        assert!(!body.contains("ReasoningEffort::Minimal"), "{marker}");
        assert!(!body.contains("temperature: None"), "{marker}");
    }
    let replay = handler_body("async fn replay_turn(");
    assert!(replay.contains("prepare_start_stream_params(PrepareChatInput {"));
    assert!(replay.contains("enforce_mcp_tool_allowlist("));
    assert!(replay.contains("run_agentic_response("));
}

async fn test_db() -> Option<crate::db::Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    crate::db::Db::connect(url.trim(), 4).await.ok()
}

async fn stored_user_turn(
    db: &crate::db::Db,
    kek: &Arc<RootKek>,
    owner: &AuthedUser,
    parameters: Option<&StoredTurnParameters>,
) -> Uuid {
    let session_id = Uuid::new_v4();
    crate::routes::chat::persist::ensure_session_provisioned(db, kek, owner, session_id)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let model = crate::admin::ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-5".into(),
    };
    crate::routes::chat::persist::persist_message(
        db,
        owner,
        kek,
        crate::routes::chat::persist::NewMessage {
            session_id,
            role: crate::providers::MessageRole::User,
            content: "Summarise the release",
            model: &model,
            parent_id: None,
            tokens_prompt: 0,
            tokens_completion: 0,
            turn_parameters: parameters.map(super::MessageTurnMetadata::Replay),
        },
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"))
}

async fn loaded(
    db: &crate::db::Db,
    kek: &Arc<RootKek>,
    caller: &AuthedUser,
    message_id: Uuid,
) -> crate::error::Result<StoredTurnParameters> {
    let mut scoped = db
        .scope(caller)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let outcome = super::load_turn_parameters(&mut scoped, kek, caller, message_id).await;
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    outcome
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_user_turn_keeps_its_sealed_parameters_for_its_owner_only() {
    let Some(db) = test_db().await else {
        return;
    };
    let kek = kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let other = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let stored = StoredTurnParameters::from_body(&full_turn());
    let message_id = stored_user_turn(&db, &kek, &owner, Some(&stored)).await;

    let reread = loaded(&db, &kek, &owner, message_id)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(reread, stored);
    assert!(matches!(
        loaded(&db, &kek, &other, message_id).await,
        Err(crate::error::GatewayError::NotFound)
    ));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_message_without_stored_parameters_cannot_be_replayed() {
    let Some(db) = test_db().await else {
        return;
    };
    let kek = kek();
    let owner = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let message_id = stored_user_turn(&db, &kek, &owner, None).await;
    assert!(matches!(
        loaded(&db, &kek, &owner, message_id).await,
        Err(crate::error::GatewayError::BadRequest(_))
    ));
}
