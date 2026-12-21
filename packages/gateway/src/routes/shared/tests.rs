use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use chrono::{Duration, Utc};
use secrecy::SecretString;
use uuid::Uuid;

use super::*;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::ids::{TenantId, UserId};
use ellmgate_gateway_api::share::{DepartmentGrant, ShareGrants};
use gateway_core::session_export::{
    SessionExportAudienceChange, SessionExportAudienceView, SessionExportAuthorization,
    SessionExportRegistration, SessionExportStatus, ShareAudienceEntry,
};

#[derive(Default)]
struct FakeConsole {
    audience: Mutex<HashSet<String>>,
    revoked: AtomicBool,
    outage: AtomicBool,
    legal_hold: AtomicBool,
    registrations: Mutex<Vec<SessionExportRegisterRequest>>,
    issued: Mutex<Vec<Uuid>>,
    allowed_views: Mutex<Vec<(Uuid, String)>>,
    denied_views: Mutex<Vec<(Uuid, String)>>,
    deleted: Mutex<Vec<Uuid>>,
    grants: Mutex<Option<ShareGrants>>,
    updates: Mutex<Vec<ShareGrants>>,
}

impl FakeConsole {
    fn owns(&self, export_id: Uuid, owner: &SessionExportPrincipal) -> bool {
        let known = self.issued.lock().unwrap().last() == Some(&export_id);
        let owner_subject = self
            .registrations
            .lock()
            .unwrap()
            .last()
            .map(|registration| registration.owner_subject.clone());
        known && owner_subject.as_deref() == Some(owner.subject.as_str())
    }

    fn view(&self, export_id: Uuid) -> SessionExportAudienceView {
        let grants = self.grants.lock().unwrap().clone().unwrap_or_default();
        let status = if self.revoked.load(Ordering::SeqCst) {
            SessionExportStatus::Revoked
        } else {
            SessionExportStatus::Live
        };
        SessionExportAudienceView {
            export_id,
            purpose: SharePurpose::Colleague,
            status,
            expires_at: Utc::now() + Duration::days(60),
            legal_hold: self.legal_hold.load(Ordering::SeqCst),
            audience: grants
                .users
                .iter()
                .map(|id| ShareAudienceEntry {
                    kind: ellmgate_gateway_api::share::ShareAudienceKind::User,
                    id: *id,
                    name: Some("Colleague".into()),
                    email: None,
                    include_sub_departments: false,
                })
                .collect(),
        }
    }
}

#[async_trait]
impl ShareConsole for FakeConsole {
    async fn register(
        &self,
        request: &SessionExportRegisterRequest,
    ) -> Result<SessionExportRegistration> {
        if self.outage.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let export_id = Uuid::new_v4();
        let mut audience = self.audience.lock().unwrap();
        audience.clear();
        audience.extend(request.audience.users.iter().map(Uuid::to_string));
        *self.grants.lock().unwrap() = Some(request.audience.clone());
        self.registrations.lock().unwrap().push(request.clone());
        self.issued.lock().unwrap().push(export_id);
        Ok(SessionExportRegistration {
            export_id,
            owner_user_id: request.owner_subject.parse().unwrap(),
            purpose: request.purpose,
            expires_at: Utc::now() + Duration::days(i64::from(request.ttl_days.unwrap_or(30))),
        })
    }

    async fn authorize(
        &self,
        export_id: Uuid,
        viewer: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAuthorization>> {
        if self.outage.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let registration = self.registrations.lock().unwrap().last().cloned();
        let Some(registration) = registration else {
            return Ok(None);
        };
        let known = self.issued.lock().unwrap().last() == Some(&export_id);
        let in_audience = self.audience.lock().unwrap().contains(&viewer.subject);
        let is_owner = viewer.subject == registration.owner_subject;
        if !known || self.revoked.load(Ordering::SeqCst) || !(in_audience || is_owner) {
            self.denied_views
                .lock()
                .unwrap()
                .push((export_id, viewer.subject.clone()));
            return Ok(None);
        }
        self.allowed_views
            .lock()
            .unwrap()
            .push((export_id, viewer.subject.clone()));
        Ok(Some(SessionExportAuthorization {
            export_id,
            allowed: true,
            via: if is_owner {
                "owner".into()
            } else {
                "user".into()
            },
            owner_user_id: registration.owner_subject.parse().unwrap(),
            purpose: registration.purpose,
            expires_at: Utc::now() + Duration::days(30),
            owner_display_name: Some("Owner Person".into()),
        }))
    }

    async fn delete(
        &self,
        export_id: Uuid,
        _actor: &SessionExportPrincipal,
    ) -> Result<SessionExportDeletion> {
        if self.outage.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        if self.legal_hold.load(Ordering::SeqCst) {
            return Ok(SessionExportDeletion::LegalHold);
        }
        self.deleted.lock().unwrap().push(export_id);
        Ok(SessionExportDeletion::Deleted)
    }

    async fn access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAudienceView>> {
        if self.outage.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(self.owns(export_id, owner).then(|| self.view(export_id)))
    }

    async fn update_access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
        audience: &ShareGrants,
    ) -> Result<SessionExportAudienceChange> {
        if self.outage.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        if !self.owns(export_id, owner) {
            return Ok(SessionExportAudienceChange::NotFound);
        }
        if self.legal_hold.load(Ordering::SeqCst) {
            return Ok(SessionExportAudienceChange::LegalHold);
        }
        if self.revoked.load(Ordering::SeqCst) {
            return Ok(SessionExportAudienceChange::Inactive);
        }
        self.updates.lock().unwrap().push(audience.clone());
        *self.grants.lock().unwrap() = Some(audience.clone());
        let mut members = self.audience.lock().unwrap();
        members.clear();
        members.extend(audience.users.iter().map(Uuid::to_string));
        drop(members);
        Ok(SessionExportAudienceChange::Updated(self.view(export_id)))
    }
}

fn body_for(users: Vec<Uuid>) -> CreateShareRequest {
    CreateShareRequest {
        grants: ShareGrants {
            users,
            roles: vec![],
            departments: vec![],
        },
        ttl_days: Some(7),
        purpose: None,
    }
}

#[test]
fn an_empty_colleague_audience_is_rejected() {
    assert!(matches!(
        validate_share_body(&body_for(vec![])),
        Err(GatewayError::BadRequest(_))
    ));
}

#[test]
fn a_support_share_may_leave_the_audience_to_the_console() {
    let body = CreateShareRequest {
        purpose: Some(SharePurpose::Support),
        ..body_for(vec![])
    };
    assert_eq!(validate_share_body(&body).unwrap(), SharePurpose::Support);
}

#[test]
fn an_out_of_range_ttl_is_rejected() {
    let zero = CreateShareRequest {
        ttl_days: Some(0),
        ..body_for(vec![Uuid::new_v4()])
    };
    let huge = CreateShareRequest {
        ttl_days: Some(MAX_TTL_DAYS + 1),
        ..body_for(vec![Uuid::new_v4()])
    };
    assert!(validate_share_body(&zero).is_err());
    assert!(validate_share_body(&huge).is_err());
}

#[test]
fn the_share_body_rejects_unknown_fields_and_parses_departments() {
    let parsed: std::result::Result<CreateShareRequest, _> =
        serde_json::from_str(r#"{"grants":{"users":[]},"public":true}"#);
    assert!(parsed.is_err());
    let id = Uuid::new_v4();
    let parsed: CreateShareRequest = serde_json::from_str(&format!(
        r#"{{"grants":{{"departments":[{{"id":"{id}","includeSubDepartments":true}}]}},"ttlDays":14,"purpose":"colleague"}}"#
    ))
    .unwrap();
    assert_eq!(
        parsed.grants.departments,
        vec![DepartmentGrant {
            id,
            include_sub_departments: true
        }]
    );
    assert_eq!(parsed.ttl_days, Some(14));
}

#[test]
fn console_titles_are_single_line_bounded_and_never_empty() {
    assert_eq!(console_title("a\r\nb"), "a  b");
    assert_eq!(console_title("   "), FALLBACK_TITLE);
    let astral = "\u{1F600}".repeat(150);
    let bounded = console_title(&astral);
    assert!(bounded.encode_utf16().count() <= MAX_TITLE_CHARS);
}

#[test]
fn audience_queries_reject_controls_and_long_input() {
    assert!(validate_audience_query(Some("ab\u{0}")).is_err());
    assert!(validate_audience_query(Some(&"x".repeat(101))).is_err());
    assert_eq!(validate_audience_query(Some("  ann ")).unwrap(), "ann");
    assert_eq!(validate_audience_query(None).unwrap(), "");
}

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Some(Db::connect(&url, 4).await.expect("connect"))
}

fn kek() -> Arc<RootKek> {
    Arc::new(RootKek::from_secret(&SecretString::from("x".repeat(32))).expect("root kek"))
}

async fn seed_session(db: &Db, kek: &RootKek, owner: &AuthedUser) -> Uuid {
    let mut scoped = db.scope(owner).await.unwrap();
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::SESSION_TITLE,
        b"Quarterly plan",
    )
    .unwrap();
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
    .unwrap();
    scoped.commit().await.unwrap();
    id
}

async fn add_message(
    db: &Db,
    kek: &RootKek,
    owner: &AuthedUser,
    session_id: Uuid,
    role: &str,
    parent: Option<Uuid>,
    text: &str,
) -> Uuid {
    let mut scoped = db.scope(owner).await.unwrap();
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::MESSAGE_CONTENT,
        text.as_bytes(),
    )
    .unwrap();
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id,tenant_id,user_id,role,parent_id,content_ct,content_nonce)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    )
    .bind(session_id)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(role)
    .bind(parent)
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2")
        .bind(id)
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.commit().await.unwrap();
    id
}

struct Fixture {
    db: Db,
    kek: Arc<RootKek>,
    console: FakeConsole,
    owner: AuthedUser,
    colleague: AuthedUser,
    outsider: AuthedUser,
    session_id: Uuid,
    last_message: Uuid,
}

async fn fixture() -> Option<Fixture> {
    let db = connect().await?;
    let kek = kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let colleague = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let outsider = AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4()));
    let session_id = seed_session(&db, &kek, &owner).await;
    let first = add_message(&db, &kek, &owner, session_id, "user", None, "question").await;
    let last_message = add_message(
        &db,
        &kek,
        &owner,
        session_id,
        "assistant",
        Some(first),
        "answer",
    )
    .await;
    Some(Fixture {
        db,
        kek,
        console: FakeConsole::default(),
        owner,
        colleague,
        outsider,
        session_id,
        last_message,
    })
}

async fn share_with_colleague(f: &Fixture) -> ShareInfo {
    create_share_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.owner,
        f.session_id,
        &body_for(vec![f.colleague.user().as_uuid()]),
    )
    .await
    .expect("share created")
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_colleague_in_the_audience_sees_the_transcript_with_provenance() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    let registered = f.console.registrations.lock().unwrap()[0].clone();
    assert_eq!(registered.title, "Quarterly plan");
    assert_eq!(registered.ttl_days, Some(7));
    let view = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id)
        .await
        .expect("colleague view");
    assert_eq!(view.title, "Quarterly plan");
    let page = share_messages_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.colleague,
        info.share_id,
        &MessageListQuery::default(),
    )
    .await
    .expect("colleague page");
    let texts: Vec<&str> = page.data.iter().map(|m| m.content.as_str()).collect();
    assert_eq!(texts, vec!["question", "answer"]);
    assert_eq!(page.next_cursor, None);
    assert_eq!(
        view.provenance.owner_display_name.as_deref(),
        Some("Owner Person")
    );
    assert_eq!(view.provenance.purpose, SharePurpose::Colleague);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_same_tenant_user_outside_the_audience_gets_404_and_the_denial_is_audited() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.outsider, info.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
    let denied = f.console.denied_views.lock().unwrap().clone();
    assert_eq!(
        denied,
        vec![(info.export_id, f.outsider.user().as_uuid().to_string())]
    );
    assert!(f.console.allowed_views.lock().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_foreign_tenant_user_never_resolves_the_share() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    let foreign = AuthedUser::for_test(
        TenantId::new(Uuid::new_v4()),
        UserId::new(f.colleague.user().as_uuid()),
    );
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &foreign, info.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
    assert!(f.console.allowed_views.lock().unwrap().is_empty());
    assert!(f.console.denied_views.lock().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn messages_added_after_sharing_are_not_visible() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    add_message(
        &f.db,
        &f.kek,
        &f.owner,
        f.session_id,
        "user",
        Some(f.last_message),
        "a later secret",
    )
    .await;
    let page = share_messages_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.colleague,
        info.share_id,
        &MessageListQuery::default(),
    )
    .await
    .expect("colleague page");
    let texts: Vec<&str> = page.data.iter().map(|m| m.content.as_str()).collect();
    assert_eq!(texts, vec!["question", "answer"]);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn the_shared_transcript_pages_newest_first() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    let first_query = MessageListQuery {
        include_persona_names: false,
        cursor: None,
        limit: Some(1),
    };
    let newest = share_messages_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.colleague,
        info.share_id,
        &first_query,
    )
    .await
    .expect("newest page");
    assert_eq!(newest.data.len(), 1);
    assert_eq!(newest.data[0].content, "answer");
    let older_query = MessageListQuery {
        include_persona_names: false,
        cursor: newest.next_cursor.clone(),
        limit: Some(1),
    };
    let older = share_messages_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.colleague,
        info.share_id,
        &older_query,
    )
    .await
    .expect("older page");
    assert_eq!(older.data[0].content, "question");
    assert_eq!(older.next_cursor, None);
    let outsider = share_messages_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.outsider,
        info.share_id,
        &MessageListQuery::default(),
    )
    .await;
    assert!(matches!(outsider, Err(GatewayError::NotFound)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_admin_revoke_in_the_console_blocks_the_next_view() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id)
        .await
        .expect("view before revoke");
    f.console.revoked.store(true, Ordering::SeqCst);
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_console_outage_fails_closed() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    f.console.outage.store(true, Ordering::SeqCst);
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    let create = create_share_for(
        &f.db,
        &f.kek,
        &f.console,
        &f.owner,
        f.session_id,
        &body_for(vec![f.colleague.user().as_uuid()]),
    )
    .await;
    assert!(matches!(create, Err(GatewayError::AdminConsoleUnavailable)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn resharing_replaces_the_link_and_removes_the_old_export() {
    let Some(f) = fixture().await else { return };
    let first = share_with_colleague(&f).await;
    let second = share_with_colleague(&f).await;
    assert_ne!(first.share_id, second.share_id);
    assert_eq!(*f.console.deleted.lock().unwrap(), vec![first.export_id]);
    let stale = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, first.share_id).await;
    assert!(matches!(stale, Err(GatewayError::NotFound)));
    view_share_for(&f.db, &f.kek, &f.console, &f.colleague, second.share_id)
        .await
        .expect("new link works");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn the_owner_unshare_deletes_the_export_and_a_peer_cannot_unshare() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    revoke_share_for(&f.db, &f.console, &f.colleague, f.session_id)
        .await
        .expect("peer unshare is a no-op");
    assert!(f.console.deleted.lock().unwrap().is_empty());
    revoke_share_for(&f.db, &f.console, &f.owner, f.session_id)
        .await
        .expect("owner unshare");
    assert_eq!(*f.console.deleted.lock().unwrap(), vec![info.export_id]);
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_unshare_under_legal_hold_or_outage_still_stops_viewing() {
    let Some(f) = fixture().await else { return };
    let info = share_with_colleague(&f).await;
    f.console.legal_hold.store(true, Ordering::SeqCst);
    revoke_share_for(&f.db, &f.console, &f.owner, f.session_id)
        .await
        .expect("held unshare");
    f.console.legal_hold.store(false, Ordering::SeqCst);
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));

    let again = share_with_colleague(&f).await;
    f.console.outage.store(true, Ordering::SeqCst);
    let failed = revoke_share_for(&f.db, &f.console, &f.owner, f.session_id).await;
    assert!(matches!(failed, Err(GatewayError::AdminConsoleUnavailable)));
    f.console.outage.store(false, Ordering::SeqCst);
    let outcome = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, again.share_id).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_empty_chat_cannot_be_shared() {
    let Some(db) = connect().await else { return };
    let kek = kek();
    let owner = AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let session_id = seed_session(&db, &kek, &owner).await;
    let console = FakeConsole::default();
    let outcome = create_share_for(
        &db,
        &kek,
        &console,
        &owner,
        session_id,
        &body_for(vec![Uuid::new_v4()]),
    )
    .await;
    assert!(matches!(outcome, Err(GatewayError::BadRequest(_))));
    assert!(console.registrations.lock().unwrap().is_empty());
}

#[path = "access_tests.rs"]
mod access;
