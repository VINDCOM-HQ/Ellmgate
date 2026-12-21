use std::sync::Arc;

use axum::extract::{Path, Query, State};
use ellmgate_gateway_api::sessions::MessageListQuery;
use secrecy::SecretString;
use uuid::Uuid;

use super::{list_messages, load_session_messages};
use crate::auth::AuthedUser;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Some(Db::connect(&url, 4).await.expect("connect"))
}

fn kek() -> Arc<RootKek> {
    Arc::new(RootKek::from_secret(&SecretString::from("m".repeat(32))).expect("root kek"))
}

async fn seed_session(db: &Db, kek: &RootKek, owner: &AuthedUser) -> Uuid {
    let mut scoped = db.scope(owner).await.expect("scope");
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::SESSION_TITLE,
        b"Paging",
    )
    .expect("seal title");
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("insert session");
    scoped.commit().await.expect("commit");
    id
}

async fn add_message(
    db: &Db,
    kek: &RootKek,
    owner: &AuthedUser,
    session_id: Uuid,
    parent: Option<Uuid>,
    text: &str,
) -> Uuid {
    let mut scoped = db.scope(owner).await.expect("scope");
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::MESSAGE_CONTENT,
        text.as_bytes(),
    )
    .expect("seal message");
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id,tenant_id,user_id,role,parent_id,content_ct,content_nonce)
         VALUES ($1,$2,$3,'user',$4,$5,$6) RETURNING id",
    )
    .bind(session_id)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(parent)
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("insert message");
    scoped.commit().await.expect("commit");
    id
}

async fn page(
    db: &Db,
    kek: &Arc<RootKek>,
    user: &AuthedUser,
    session_id: Uuid,
    cursor: Option<String>,
) -> Result<(Vec<String>, Option<String>), GatewayError> {
    let axum::Json(page) = list_messages(
        user.clone(),
        State(db.clone()),
        State(Arc::clone(kek)),
        Path(session_id),
        Query(MessageListQuery {
            include_persona_names: false,
            cursor,
            limit: Some(2),
        }),
    )
    .await?;
    Ok((
        page.data
            .into_iter()
            .map(|message| message.content)
            .collect(),
        page.next_cursor,
    ))
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn the_session_transcript_pages_newest_first_with_each_page_in_order() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let session_id = seed_session(&db, &kek, &owner).await;
    let mut parent = None;
    for text in ["one", "two", "three", "four", "five"] {
        parent = Some(add_message(&db, &kek, &owner, session_id, parent, text).await);
    }

    let (newest, cursor) = page(&db, &kek, &owner, session_id, None)
        .await
        .expect("newest page");
    assert_eq!(newest, ["four", "five"]);
    let (middle, cursor) = page(&db, &kek, &owner, session_id, cursor)
        .await
        .expect("middle page");
    assert_eq!(middle, ["two", "three"]);
    let (oldest, cursor) = page(&db, &kek, &owner, session_id, cursor)
        .await
        .expect("oldest page");
    assert_eq!(oldest, ["one"]);
    assert_eq!(cursor, None);

    let whole = load_session_messages(&db, &kek, owner.tenant(), owner.user(), session_id)
        .await
        .expect("whole transcript");
    let texts: Vec<&str> = whole
        .iter()
        .map(|message| message.content.as_str())
        .collect();
    assert_eq!(texts, ["one", "two", "three", "four", "five"]);

    let stranger = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    assert!(matches!(
        page(&db, &kek, &stranger, session_id, None).await,
        Err(GatewayError::NotFound)
    ));
    let foreign = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    assert!(matches!(
        page(&db, &kek, &foreign, session_id, None).await,
        Err(GatewayError::NotFound)
    ));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn explicit_persona_names_are_projected_only_for_the_owner_and_correct_parent_turn() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let owner = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let session = seed_session(&db, &kek, &owner).await;
    let mut last = None;
    let mut replies = Vec::new();
    for name in [Some("build"), Some("API Reviewer"), None] {
        let prompt = add_message(&db, &kek, &owner, session, last, "fixture").await;
        let reply = add_message(&db, &kek, &owner, session, Some(prompt), "fixture").await;
        let mut scoped = db.scope(&owner).await.expect("scope");
        sqlx::query("UPDATE chat_messages SET role = 'assistant' WHERE id = $1")
            .bind(reply)
            .execute(scoped.tx().as_mut())
            .await
            .expect("reply");
        if let Some(name) = name {
            let bytes =
                serde_json::to_vec(&serde_json::json!({"model":"fixture","personaName":name}))
                    .expect("parameters");
            let sealed = crypto::seal(
                &kek,
                owner.tenant(),
                owner.user(),
                crypto::aad::TURN_PARAMETERS,
                &bytes,
            )
            .expect("seal");
            sqlx::query("UPDATE chat_messages SET turn_parameters_ct=$1, turn_parameters_nonce=$2 WHERE id=$3")
                .bind(sealed.ciphertext).bind(sealed.nonce.to_vec()).bind(prompt)
                .execute(scoped.tx().as_mut()).await.expect("parameters");
        }
        scoped.commit().await.expect("commit");
        replies.push((reply, name));
        last = Some(reply);
    }

    let parent = add_message(&db, &kek, &owner, session, last, "default persona request").await;
    let model = crate::admin::ModelInfo {
        provider_id: "fixture".into(),
        model_id: "fixture".into(),
    };
    for resolved in ["Plan Agent", "Renamed default"] {
        let reply = crate::routes::chat::persist_message(
            &db,
            &owner,
            &kek,
            crate::routes::chat::NewMessage {
                session_id: session,
                role: crate::providers::MessageRole::Assistant,
                content: "fixture",
                model: &model,
                parent_id: Some(parent),
                tokens_prompt: 0,
                tokens_completion: 0,
                turn_parameters: Some(
                    crate::routes::chat::turn_replay::MessageTurnMetadata::ReplyPersona(resolved),
                ),
            },
        )
        .await
        .expect("reply with its resolved persona");
        replies.push((reply, Some(resolved)));
    }
    for include in [false, true] {
        let axum::Json(page) = list_messages(
            owner.clone(),
            State(db.clone()),
            State(Arc::clone(&kek)),
            Path(session),
            Query(MessageListQuery {
                include_persona_names: include,
                ..Default::default()
            }),
        )
        .await
        .expect("page");
        for (id, name) in &replies {
            let reply = page.data.iter().find(|m| &m.id == id).expect("reply");
            assert_eq!(
                reply.persona_name.as_deref(),
                if include { *name } else { None }
            );
        }
    }
    let other = AuthedUser::for_test(owner.tenant(), UserId::new(Uuid::new_v4()));
    assert!(matches!(
        list_messages(
            other,
            State(db.clone()),
            State(kek),
            Path(session),
            Query(MessageListQuery {
                include_persona_names: true,
                ..Default::default()
            })
        )
        .await,
        Err(GatewayError::NotFound)
    ));
}
