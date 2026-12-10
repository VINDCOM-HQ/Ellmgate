use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use chrono::TimeZone;
use ellmgate_gateway_api::share::{AudienceKinds, SharePolicySummary, SharePurpose};
use secrecy::SecretString;
use uuid::Uuid;

use super::*;
use crate::admin::{LicenseState, LicenseStatus, LicenseTier, UserStatus};
use crate::crypto::{self, RootKek};
use crate::error_family::ErrorFamily;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn active() -> UserStatus {
    UserStatus {
        enabled: true,
        tenant_enabled: true,
        suspended: false,
    }
}

fn policy(owner_can_download: bool) -> SharePolicySummary {
    SharePolicySummary {
        enabled: true,
        default_ttl_days: 30,
        max_ttl_days: 90,
        allowed_purposes: vec![SharePurpose::Colleague],
        audience: AudienceKinds {
            users: true,
            roles: true,
            departments: true,
            include_sub_departments: true,
        },
        support_role_ids: Vec::new(),
        owner_can_download,
    }
}

fn admin_with(policy: Option<SharePolicySummary>) -> Arc<FakeAdmin> {
    Arc::new(FakeAdmin {
        user_status: Some(active()),
        share_policy: policy,
        ..FakeAdmin::default()
    })
}

fn as_client(admin: &Arc<FakeAdmin>) -> Arc<dyn AdminClient> {
    admin.clone()
}

fn person() -> AuthedUser {
    AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn lazy_db() -> Db {
    Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .unwrap_or_else(|error| panic!("{error:?}"))
}

fn kek() -> Arc<RootKek> {
    Arc::new(
        RootKek::from_secret(&SecretString::from("e".repeat(32)))
            .unwrap_or_else(|error| panic!("{error}")),
    )
}

fn bearer() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer person-token"),
    );
    headers
}

fn expired_licence() -> LicenseStatus {
    LicenseStatus {
        enforced: true,
        status: LicenseState::Expired,
        licensed: false,
        tier: LicenseTier::Community,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    }
}

async fn download_as(
    admin: Arc<dyn AdminClient>,
    db: &Db,
    kek: &Arc<RootKek>,
    caller: &AuthedUser,
    headers: HeaderMap,
    session_id: Uuid,
) -> Result<SessionDownload> {
    answer_download(
        caller.clone(),
        db.clone(),
        Arc::clone(kek),
        admin,
        headers,
        session_id,
    )
    .await
    .map(|axum::Json(reply)| reply.data)
}

fn status_of(outcome: &Result<SessionDownload>) -> StatusCode {
    match outcome {
        Ok(_) => StatusCode::OK,
        Err(error) => error.status(),
    }
}

fn message(role: MessageRole, content: &str, model: Option<&str>) -> DownloadMessage {
    DownloadMessage {
        role,
        model_id: model.map(str::to_string),
        content: content.to_string(),
        sealed_content_unavailable: false,
    }
}

#[test]
fn the_markdown_names_each_speaker_and_the_export_time() {
    let at = chrono::Utc
        .with_ymd_and_hms(2026, 12, 9, 3, 15, 0)
        .single()
        .unwrap_or_else(|| panic!("fixed time"));
    let markdown = render_markdown(
        "Quarterly planning",
        at,
        &[
            message(MessageRole::User, "  Summarise the plan.\n", None),
            message(
                MessageRole::Assistant,
                "Here is the summary.",
                Some("gpt-4o"),
            ),
            message(MessageRole::Assistant, "Again.", None),
            message(MessageRole::System, "Context.", None),
        ],
    );
    assert_eq!(
        markdown,
        "# Quarterly planning\n\n_Exported 2026-12-09T03:15:00Z_\n\n## You\n\nSummarise the plan.\n\n## Assistant (gpt-4o)\n\nHere is the summary.\n\n## Assistant\n\nAgain.\n\n## System\n\nContext.\n"
    );
}

#[test]
fn a_title_cannot_break_out_of_its_heading() {
    assert_eq!(download_title("Plan\n# Injected"), "Plan # Injected");
    assert_eq!(download_title(" \t\n"), "Conversation");
    let markdown = render_markdown(
        &download_title("A\r\nB"),
        chrono::Utc::now(),
        &[message(MessageRole::Assistant, "x", Some("m\n## You"))],
    );
    assert!(markdown.starts_with("# A  B\n"));
    assert!(markdown.contains("## Assistant (m ## You)\n"));
}

#[test]
fn a_refused_download_answers_a_stable_code() {
    let large = GatewayError::Refused(CHAT_DOWNLOAD_TOO_LARGE);
    assert_eq!(large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(large.house_code(), "chat_download_too_large");
    assert!(large.client_message().contains("too large"));
    let error = GatewayError::Refused(CHAT_DOWNLOAD_DISABLED);
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.house_code(), "chat_download_disabled");
    assert!(error.client_message().contains("downloading chats"));
    let response = error.into_response_for(ErrorFamily::House);
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .map(|value| value.as_bytes()),
        Some(b"chat_download_disabled".as_slice())
    );
}

#[test]
fn the_download_audit_carries_ids_and_counts_and_never_a_title() {
    let caller = person();
    let session = Uuid::new_v4();
    let event = SessionDownloadAuditEvent::new(caller.user(), session, 7);
    let json = serde_json::to_value(&event).unwrap_or_else(|error| panic!("{error}"));
    let mut keys: Vec<&str> = json
        .as_object()
        .map(|object| object.keys().map(String::as_str).collect())
        .unwrap_or_default();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "action",
            "format",
            "messages",
            "requestId",
            "sessionId",
            "userId"
        ]
    );
    assert_eq!(json["action"], "gateway.session.download");
    assert_eq!(json["format"], "markdown");
    assert_eq!(json["messages"], 7);
    assert_eq!(json["sessionId"], session.to_string());
    assert_eq!(json["userId"], caller.user().as_uuid().to_string());
}

#[tokio::test]
async fn downloads_switched_off_in_the_console_policy_are_refused_without_an_audit() {
    let admin = admin_with(Some(policy(false)));
    let outcome = download_as(
        as_client(&admin),
        &lazy_db(),
        &kek(),
        &person(),
        bearer(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(
        &outcome,
        Err(GatewayError::Refused(refusal)) if refusal.code() == "chat_download_disabled"
    ));
    assert_eq!(status_of(&outcome), StatusCode::FORBIDDEN);
    assert!(admin.session_download_audits().is_empty());
}

#[tokio::test]
async fn an_unreachable_console_refuses_the_download() {
    let admin = admin_with(None);
    let outcome = download_as(
        as_client(&admin),
        &lazy_db(),
        &kek(),
        &person(),
        bearer(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    assert_eq!(status_of(&outcome), StatusCode::SERVICE_UNAVAILABLE);
    assert!(admin.session_download_audits().is_empty());
}

#[tokio::test]
async fn a_bot_cannot_download_a_chat() {
    let bot = crate::test_support::delegation::delegated_user(
        TenantId::new(Uuid::new_v4()),
        UserId::new(Uuid::new_v4()),
        crate::test_support::delegation::delegation(&["recall"], &[]),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"));
    let admin = admin_with(Some(policy(true)));
    let outcome = download_as(
        as_client(&admin),
        &lazy_db(),
        &kek(),
        &bot,
        bearer(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::BotScope))
    ));
    assert!(admin.session_download_audits().is_empty());
}

#[tokio::test]
async fn an_inactive_person_or_an_unusable_licence_cannot_download() {
    let suspended = Arc::new(FakeAdmin {
        user_status: Some(UserStatus {
            suspended: true,
            ..active()
        }),
        share_policy: Some(policy(true)),
        ..FakeAdmin::default()
    });
    let outcome = download_as(
        as_client(&suspended),
        &lazy_db(),
        &kek(),
        &person(),
        bearer(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
    let expired = Arc::new(FakeAdmin {
        user_status: Some(active()),
        license: Some(expired_licence()),
        share_policy: Some(policy(true)),
        ..FakeAdmin::default()
    });
    let outcome = download_as(
        as_client(&expired),
        &lazy_db(),
        &kek(),
        &person(),
        bearer(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::License))
    ));
    assert!(suspended.session_download_audits().is_empty());
    assert!(expired.session_download_audits().is_empty());
}

#[tokio::test]
async fn a_request_without_a_bearer_is_unauthenticated() {
    let admin = admin_with(Some(policy(true)));
    let outcome = download_as(
        as_client(&admin),
        &lazy_db(),
        &kek(),
        &person(),
        HeaderMap::new(),
        Uuid::new_v4(),
    )
    .await;
    assert!(matches!(outcome, Err(GatewayError::Unauthenticated)));
}

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Db::connect(url.trim(), 4).await.ok()
}

async fn seed_chat(db: &Db, kek: &RootKek, owner: &AuthedUser, title: &str) -> Uuid {
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::SESSION_TITLE,
        title.as_bytes(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    id
}

fn sealed_content(kek: &RootKek, owner: &AuthedUser, text: &str) -> crypto::Sealed {
    crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::MESSAGE_CONTENT,
        text.as_bytes(),
    )
    .unwrap_or_else(|error| panic!("{error}"))
}

struct Turn<'a> {
    parent: Option<Uuid>,
    role: &'a str,
    text: &'a str,
}

async fn add_message(
    db: &Db,
    kek: &RootKek,
    owner: &AuthedUser,
    session_id: Uuid,
    turn: Turn<'_>,
) -> Uuid {
    let sealed = sealed_content(kek, owner, turn.text);
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, parent_id, content_ct, content_nonce)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(session_id)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(turn.role)
    .bind(turn.parent)
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    id
}

async fn point_leaf(db: &Db, owner: &AuthedUser, session_id: Uuid, leaf: Uuid) {
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2")
        .bind(leaf)
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
}

async fn add_chain(db: &Db, kek: &RootKek, owner: &AuthedUser, session_id: Uuid, count: i64) {
    let sealed = sealed_content(kek, owner, "x");
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let leaf: Uuid = sqlx::query_scalar(
        "WITH ids AS (
             SELECT gen_random_uuid() AS id, step FROM generate_series(1, $5::bigint) AS step
         ),
         chain AS (
             SELECT id, lag(id) OVER (ORDER BY step) AS parent_id, step FROM ids
         ),
         inserted AS (
             INSERT INTO chat_messages (id, parent_id, session_id, tenant_id, user_id, role, content_ct, content_nonce)
             SELECT id, parent_id, $1, $2, $3, 'user', $4, $6 FROM chain
             RETURNING id
         )
         SELECT id FROM chain ORDER BY step DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(count)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    point_leaf(db, owner, session_id, leaf).await;
}

struct World {
    db: Db,
    kek: Arc<RootKek>,
    owner: AuthedUser,
    chat: Uuid,
    question: Uuid,
}

async fn world() -> Option<World> {
    let db = connect().await?;
    let kek = kek();
    let owner = person();
    let chat = seed_chat(&db, &kek, &owner, "Merger plan").await;
    let question = add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: None,
            role: "user",
            text: "What is the deal value?",
        },
    )
    .await;
    let answer = add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: Some(question),
            role: "assistant",
            text: "It is confidential.",
        },
    )
    .await;
    point_leaf(&db, &owner, chat, answer).await;
    Some(World {
        db,
        kek,
        owner,
        chat,
        question,
    })
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn the_owner_downloads_the_chat_as_markdown_and_the_download_is_audited() {
    let Some(w) = world().await else { return };
    let admin = admin_with(Some(policy(true)));
    let outcome = download_as(as_client(&admin), &w.db, &w.kek, &w.owner, bearer(), w.chat).await;
    let reply = outcome.unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(reply.session_id, w.chat);
    assert_eq!(reply.title, "Merger plan");
    assert_eq!(reply.format, SessionDownloadFormat::Markdown);
    assert_eq!(reply.media_type, "text/markdown");
    assert_eq!(reply.message_count, 2);
    assert!(!reply.sealed_content_unavailable);
    assert!(reply.content.starts_with("# Merger plan\n"));
    let question = reply
        .content
        .find("## You\n\nWhat is the deal value?")
        .unwrap_or_else(|| panic!("{}", reply.content));
    let answer = reply
        .content
        .find("## Assistant\n\nIt is confidential.")
        .unwrap_or_else(|| panic!("{}", reply.content));
    assert!(question < answer);
    let audits = admin.session_download_audits();
    assert_eq!(audits.len(), 1);
    assert_eq!(audits[0].user_id, w.owner.user());
    assert_eq!(audits[0].session_id, w.chat);
    assert_eq!(audits[0].messages, 2);
    let json = serde_json::to_string(&audits[0]).unwrap_or_default();
    assert!(!json.contains("Merger plan"));
    assert!(!json.contains("confidential"));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn anyone_but_the_owner_gets_not_found_and_nothing_is_audited() {
    let Some(w) = world().await else { return };
    let colleague = AuthedUser::for_test(w.owner.tenant(), UserId::new(Uuid::new_v4()));
    let stranger = person();
    for caller in [colleague, stranger] {
        let admin = admin_with(Some(policy(true)));
        let outcome =
            download_as(as_client(&admin), &w.db, &w.kek, &caller, bearer(), w.chat).await;
        assert!(matches!(outcome, Err(GatewayError::NotFound)));
        assert!(admin.session_download_audits().is_empty());
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn the_owner_is_refused_when_downloads_are_off() {
    let Some(w) = world().await else { return };
    let admin = admin_with(Some(policy(false)));
    let outcome = download_as(as_client(&admin), &w.db, &w.kek, &w.owner, bearer(), w.chat).await;
    assert_eq!(status_of(&outcome), StatusCode::FORBIDDEN);
    assert!(admin.session_download_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_download_that_cannot_be_audited_is_not_served() {
    let Some(w) = world().await else { return };
    let admin = Arc::new(FakeAdmin {
        user_status: Some(active()),
        share_policy: Some(policy(true)),
        session_download_audit_refused: true,
        ..FakeAdmin::default()
    });
    let outcome = download_as(as_client(&admin), &w.db, &w.kek, &w.owner, bearer(), w.chat).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    assert_eq!(status_of(&outcome), StatusCode::SERVICE_UNAVAILABLE);
}

#[test]
fn the_stored_size_check_refuses_past_either_limit() {
    let within = PathSize {
        messages: MAX_DOWNLOAD_MESSAGES,
        bytes: i64::try_from(MAX_DOWNLOAD_BYTES).unwrap_or(i64::MAX),
    };
    assert!(within.within_limits());
    assert!(
        !PathSize {
            messages: MAX_DOWNLOAD_MESSAGES + 1,
            bytes: 0,
        }
        .within_limits()
    );
    assert!(
        !PathSize {
            messages: 1,
            bytes: within.bytes + 1,
        }
        .within_limits()
    );
    assert!(
        !PathSize {
            messages: 1,
            bytes: -1,
        }
        .within_limits()
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn only_the_active_branch_is_downloaded() {
    let Some(w) = world().await else { return };
    let retried = add_message(
        &w.db,
        &w.kek,
        &w.owner,
        w.chat,
        Turn {
            parent: Some(w.question),
            role: "assistant",
            text: "Roughly forty million.",
        },
    )
    .await;
    let edited = add_message(
        &w.db,
        &w.kek,
        &w.owner,
        w.chat,
        Turn {
            parent: None,
            role: "user",
            text: "Who are the parties?",
        },
    )
    .await;
    let edited_answer = add_message(
        &w.db,
        &w.kek,
        &w.owner,
        w.chat,
        Turn {
            parent: Some(edited),
            role: "assistant",
            text: "Two subsidiaries.",
        },
    )
    .await;
    point_leaf(&w.db, &w.owner, w.chat, retried).await;
    let admin = admin_with(Some(policy(true)));
    let reply = download_as(as_client(&admin), &w.db, &w.kek, &w.owner, bearer(), w.chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(reply.message_count, 2);
    assert!(reply.content.contains("What is the deal value?"));
    assert!(reply.content.contains("Roughly forty million."));
    assert!(!reply.content.contains("It is confidential."));
    assert!(!reply.content.contains("Who are the parties?"));
    point_leaf(&w.db, &w.owner, w.chat, edited_answer).await;
    let reply = download_as(as_client(&admin), &w.db, &w.kek, &w.owner, bearer(), w.chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(reply.message_count, 2);
    let question_at = reply
        .content
        .find("## You\n\nWho are the parties?")
        .unwrap_or_else(|| panic!("{}", reply.content));
    let answer_at = reply
        .content
        .find("## Assistant\n\nTwo subsidiaries.")
        .unwrap_or_else(|| panic!("{}", reply.content));
    assert!(question_at < answer_at);
    assert!(!reply.content.contains("What is the deal value?"));
    assert_eq!(admin.session_download_audits().len(), 2);
    assert_eq!(admin.session_download_audits()[1].messages, 2);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_chat_without_an_active_leaf_follows_its_latest_message() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let owner = person();
    let chat = seed_chat(&db, &kek, &owner, "Fallback").await;
    let first = add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: None,
            role: "user",
            text: "Hello",
        },
    )
    .await;
    add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: Some(first),
            role: "assistant",
            text: "Hi there",
        },
    )
    .await;
    let admin = admin_with(Some(policy(true)));
    let reply = download_as(as_client(&admin), &db, &kek, &owner, bearer(), chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(reply.message_count, 2);
    assert!(reply.content.contains("Hello"));
    assert!(reply.content.contains("Hi there"));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_chat_with_too_many_messages_is_refused_before_it_is_read_or_audited() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let owner = person();
    let at_limit = seed_chat(&db, &kek, &owner, "At the limit").await;
    add_chain(&db, &kek, &owner, at_limit, MAX_DOWNLOAD_MESSAGES).await;
    let admin = admin_with(Some(policy(true)));
    let reply = download_as(as_client(&admin), &db, &kek, &owner, bearer(), at_limit)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(i64::from(reply.message_count), MAX_DOWNLOAD_MESSAGES);
    let over = seed_chat(&db, &kek, &owner, "Over the limit").await;
    add_chain(&db, &kek, &owner, over, MAX_DOWNLOAD_MESSAGES + 1).await;
    let refused = download_as(as_client(&admin), &db, &kek, &owner, bearer(), over).await;
    assert!(matches!(
        &refused,
        Err(GatewayError::Refused(refusal)) if refusal.code() == "chat_download_too_large"
    ));
    assert_eq!(status_of(&refused), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(admin.session_download_audits().len(), 1);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_chat_larger_than_the_byte_limit_is_refused_and_not_audited() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let owner = person();
    let chat = seed_chat(&db, &kek, &owner, "Huge").await;
    let half = "a".repeat(MAX_DOWNLOAD_BYTES / 2);
    let first = add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: None,
            role: "user",
            text: &half,
        },
    )
    .await;
    let second = add_message(
        &db,
        &kek,
        &owner,
        chat,
        Turn {
            parent: Some(first),
            role: "assistant",
            text: &half,
        },
    )
    .await;
    point_leaf(&db, &owner, chat, second).await;
    let admin = admin_with(Some(policy(true)));
    let refused = download_as(as_client(&admin), &db, &kek, &owner, bearer(), chat).await;
    assert_eq!(status_of(&refused), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(admin.session_download_audits().is_empty());
    point_leaf(&db, &owner, chat, first).await;
    let served = download_as(as_client(&admin), &db, &kek, &owner, bearer(), chat).await;
    assert_eq!(status_of(&served), StatusCode::OK);
    assert_eq!(admin.session_download_audits().len(), 1);
}

async fn redis_limiter() -> Option<RateLimiter> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    let manager = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        redis::aio::ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()?;
    Some(RateLimiter::new(
        manager,
        crate::ratelimit::RateLimitConfig::default(),
    ))
}

#[tokio::test]
async fn downloads_are_limited_per_person_per_minute() {
    let Some(limiter) = redis_limiter().await else {
        eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
        return;
    };
    let caller = person();
    let colleague = AuthedUser::for_test(caller.tenant(), UserId::new(Uuid::new_v4()));
    for _ in 0..DOWNLOADS_PER_USER_PER_MINUTE {
        limit_downloads(&limiter, &caller)
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
    }
    let limited = limit_downloads(&limiter, &caller).await;
    assert!(matches!(limited, Err(GatewayError::RateLimited)));
    limit_downloads(&limiter, &colleague)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
}
