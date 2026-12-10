use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use secrecy::SecretString;

use super::*;
use crate::crypto::{self, RootKek};
use crate::ids::{TenantId, UserId};

fn at() -> DateTime<Utc> {
    DateTime::from_timestamp(1_765_275_300, 0).unwrap_or_else(|| panic!("time"))
}

fn columns(
    reason: Option<&str>,
    class: Option<&str>,
    held_at: Option<DateTime<Utc>>,
) -> HoldColumns {
    HoldColumns {
        policy_hold_reason: reason.map(str::to_string),
        policy_hold_class: class.map(str::to_string),
        policy_hold_at: held_at,
    }
}

#[test]
fn stored_columns_become_the_session_hold() {
    let held = columns(Some("session_limit"), Some("network_outbound"), Some(at()))
        .hold()
        .unwrap_or_else(|| panic!("hold"));
    assert_eq!(held.reason, PolicyHoldReason::SessionLimit);
    assert_eq!(held.class, "network_outbound");
    assert_eq!(held.held_at, at());
    assert!(held.acknowledgement_required);
    let ended = columns(Some("policy_blocked"), Some("tool"), Some(at()))
        .hold()
        .unwrap_or_else(|| panic!("hold"));
    assert!(!ended.acknowledgement_required);
}

#[test]
fn no_hold_or_an_incomplete_or_unknown_hold_shows_nothing() {
    assert_eq!(HoldColumns::default().hold(), None);
    assert_eq!(
        columns(Some("session_limit"), None, Some(at())).hold(),
        None
    );
    assert_eq!(
        columns(Some("session_limit"), Some("tool"), None).hold(),
        None
    );
    assert_eq!(
        columns(Some("paused"), Some("tool"), Some(at())).hold(),
        None
    );
}

#[test]
fn the_refusal_is_a_conflict_named_policy_hold_with_the_engine_wording() {
    assert_eq!(POLICY_HOLD.status(), StatusCode::CONFLICT);
    assert_eq!(POLICY_HOLD.code(), "policy_hold");
    assert_eq!(
        POLICY_HOLD.message(),
        "Your organisation's policy blocked this session repeatedly. Review what was blocked and acknowledge it before you continue."
    );
    assert_eq!(POLICY_HOLD.retry_after_seconds(), None);
}

pub(crate) async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Db::connect(url.trim(), 4).await.ok()
}

pub(crate) fn person() -> AuthedUser {
    AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

pub(crate) async fn seed_chat(db: &Db, owner: &AuthedUser) -> Uuid {
    let kek = RootKek::from_secret(&SecretString::from("h".repeat(32)))
        .unwrap_or_else(|error| panic!("{error}"));
    let sealed = crypto::seal(
        &kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::SESSION_TITLE,
        b"Vendor research",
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

pub(crate) async fn stored_hold(
    db: &Db,
    owner: &AuthedUser,
    session_id: Uuid,
) -> Option<PolicyHold> {
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let row: Option<HoldColumns> = sqlx::query_as(
        "SELECT policy_hold_reason, policy_hold_class, policy_hold_at FROM chat_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    row.and_then(|columns| columns.hold())
}

fn hold(reason: PolicyHoldReason) -> PolicyHold {
    PolicyHold::new(String::from("network_outbound"), at(), reason)
}

fn refused_as_hold(outcome: Result<()>) -> bool {
    matches!(outcome, Err(GatewayError::Refused(refusal)) if refusal.code() == "policy_hold")
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_session_limit_hold_refuses_turns_until_it_is_acknowledged() {
    let Some(db) = connect().await else { return };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    assert!(begin_turn(&db, &owner, chat).await.is_ok());
    let held = hold(PolicyHoldReason::SessionLimit);
    assert!(record(&db, &owner, chat, &held).await.unwrap_or(false));
    assert_eq!(stored_hold(&db, &owner, chat).await, Some(held.clone()));
    assert!(refused_as_hold(begin_turn(&db, &owner, chat).await));
    assert!(refused_as_hold(begin_turn(&db, &owner, chat).await));
    let cleared = acknowledge(&db, &owner, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(cleared, Some(held));
    assert_eq!(stored_hold(&db, &owner, chat).await, None);
    assert!(begin_turn(&db, &owner, chat).await.is_ok());
    let again = acknowledge(&db, &owner, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(again, None);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn other_holds_clear_when_the_next_turn_starts_and_never_replace_a_session_limit_hold() {
    let Some(db) = connect().await else { return };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    for reason in [
        PolicyHoldReason::PolicyBlocked,
        PolicyHoldReason::PolicyBlockLimit,
    ] {
        assert!(
            record(&db, &owner, chat, &hold(reason))
                .await
                .unwrap_or(false)
        );
        assert_eq!(
            stored_hold(&db, &owner, chat).await.map(|held| held.reason),
            Some(reason)
        );
        assert!(begin_turn(&db, &owner, chat).await.is_ok());
        assert_eq!(stored_hold(&db, &owner, chat).await, None);
    }
    let limit = hold(PolicyHoldReason::SessionLimit);
    assert!(record(&db, &owner, chat, &limit).await.unwrap_or(false));
    assert!(
        !record(&db, &owner, chat, &hold(PolicyHoldReason::PolicyBlocked))
            .await
            .unwrap_or(true)
    );
    assert_eq!(stored_hold(&db, &owner, chat).await, Some(limit));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn only_the_owner_in_the_owner_tenant_sees_or_clears_the_hold() {
    let Some(db) = connect().await else { return };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    let held = hold(PolicyHoldReason::SessionLimit);
    assert!(record(&db, &owner, chat, &held).await.unwrap_or(false));
    let colleague = AuthedUser::for_test(owner.tenant(), UserId::new(Uuid::new_v4()));
    let foreign_tenant = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), owner.user());
    for stranger in [&colleague, &foreign_tenant] {
        assert!(matches!(
            acknowledge(&db, stranger, chat).await,
            Err(GatewayError::NotFound)
        ));
        assert!(
            !record(&db, stranger, chat, &hold(PolicyHoldReason::PolicyBlocked))
                .await
                .unwrap_or(true)
        );
        assert!(begin_turn(&db, stranger, chat).await.is_ok());
    }
    assert_eq!(stored_hold(&db, &owner, chat).await, Some(held));
}
