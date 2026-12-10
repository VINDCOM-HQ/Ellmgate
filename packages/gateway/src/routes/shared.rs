mod access;
mod console;
mod store;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use ellmgate_gateway_api::common::{Data, Page};
use ellmgate_gateway_api::sessions::{MessageListQuery, MessageRole};
use ellmgate_gateway_api::share::{
    CreateShareRequest, ShareAudienceQuery, ShareAudienceResponse, ShareInfo, ShareProvenance,
    SharePurpose, SharedMessage, SharedView,
};
use tracing::{info, warn};
use uuid::Uuid;

use crate::admin::{AdminClient, SessionDeleteAuditEvent, SessionDeleteScope};
use crate::audit_outbox::{AuditOutbox, AuditRecord};
use crate::auth::AuthedUser;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::ids::UserId;
use crate::routes::chat::{enforce_active, enforce_license};
use crate::routes::house_reply::{Cursor, page_of, page_size};
use crate::sealed_read;
use gateway_core::service_refusal::ServiceRefusal;
use gateway_core::session_export::{
    MAX_AUDIENCE_QUERY_CHARS, MAX_TITLE_CHARS, MAX_TTL_DAYS, SessionExportAuthorization,
    SessionExportDeletion, SessionExportPrincipal, SessionExportRegisterRequest,
};

pub use access::{
    SHARE_AUDIENCE_ON_LEGAL_HOLD, share_access, share_access_for, share_policy,
    update_share_access, update_share_access_for, validate_update_body,
};
pub use console::ShareConsole;

const FALLBACK_TITLE: &str = "Shared chat";

fn principal_of(authed: &AuthedUser) -> SessionExportPrincipal {
    SessionExportPrincipal::new(authed.user().as_uuid(), authed.email(), authed.groups())
}

fn bad_request(detail: &str) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::new(detail))
}

pub fn console_title(raw: &str) -> String {
    let collapsed: String = raw
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let mut units = 0usize;
    let bounded: String = collapsed
        .trim()
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= MAX_TITLE_CHARS
        })
        .collect();
    let trimmed = bounded.trim();
    if trimmed.is_empty() {
        FALLBACK_TITLE.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn validate_share_body(body: &CreateShareRequest) -> Result<SharePurpose> {
    let purpose = body.purpose.unwrap_or_default();
    if !body.grants.within_limits() {
        return Err(bad_request("the audience has too many entries"));
    }
    if purpose != SharePurpose::Support && body.grants.is_empty() {
        return Err(bad_request(
            "choose at least one person, role or department to share with",
        ));
    }
    if let Some(days) = body.ttl_days
        && !(1..=MAX_TTL_DAYS).contains(&days)
    {
        return Err(bad_request("ttlDays is out of range"));
    }
    Ok(purpose)
}

pub fn validate_audience_query(raw: Option<&str>) -> Result<String> {
    let query = raw.unwrap_or_default();
    if query.chars().count() > MAX_AUDIENCE_QUERY_CHARS || query.chars().any(char::is_control) {
        return Err(bad_request(
            "query must be at most 100 printable characters",
        ));
    }
    Ok(query.trim().to_string())
}

pub async fn create_share_for(
    db: &Db,
    kek: &RootKek,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
    body: &CreateShareRequest,
) -> Result<ShareInfo> {
    let purpose = validate_share_body(body)?;
    let owned = store::load_owned_session(db, authed, session_id).await?;
    if owned.leaf_message_id.is_none() {
        return Err(bad_request("this chat has no messages to share yet"));
    }
    let title = sealed_read::open_session_title(
        kek,
        authed.tenant(),
        authed.user(),
        session_id,
        owned.title_ct,
        &owned.title_nonce,
    );
    let registration = console
        .register(&SessionExportRegisterRequest::new(
            principal_of(authed),
            console_title(&title.text),
            purpose,
            body.ttl_days,
            body.grants.clone(),
        ))
        .await?;
    let share = store::NewShare {
        session_id,
        export_id: registration.export_id,
        leaf_message_id: owned.leaf_message_id,
        expires_at: registration.expires_at,
    };
    let share_id = match store::replace_share(db, authed, &share).await {
        Ok(id) => id,
        Err(error) => {
            discard_export(console, authed, registration.export_id).await;
            return Err(error);
        }
    };
    if let Some(previous) = owned.existing_export_id {
        discard_export(console, authed, previous).await;
    }
    info!(
        event = "share_created",
        owner = %authed.user(),
        session = %session_id,
        share = %share_id,
        export = %registration.export_id,
        purpose = registration.purpose.as_str(),
        "chat share created"
    );
    Ok(ShareInfo {
        share_id,
        export_id: registration.export_id,
        purpose: registration.purpose,
        expires_at: registration.expires_at,
    })
}

async fn discard_export(console: &dyn ShareConsole, authed: &AuthedUser, export_id: Uuid) {
    if let Err(error) = console.delete(export_id, &principal_of(authed)).await {
        warn!(export = %export_id, error = %error, "superseded session export could not be removed");
    }
}

fn denied(authed: &AuthedUser, share_id: Uuid, reason: &'static str) -> GatewayError {
    warn!(
        event = "share_view_denied",
        viewer = %authed.user(),
        share = %share_id,
        reason,
        "shared chat view denied"
    );
    GatewayError::NotFound
}

struct AuthorizedShare {
    share: store::ShareRow,
    decision: SessionExportAuthorization,
}

async fn authorize_share(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    share_id: Uuid,
) -> Result<AuthorizedShare> {
    let Some(share) = store::load_share(db, authed, share_id).await? else {
        return Err(denied(authed, share_id, "unknown"));
    };
    if !share.is_live(crate::clock::now()) {
        return Err(denied(authed, share_id, "revoked_or_expired"));
    }
    let Some(decision) = console
        .authorize(share.export_id, &principal_of(authed))
        .await?
    else {
        return Err(denied(authed, share_id, "not_in_audience"));
    };
    if decision.owner_user_id != share.owner_user_id {
        return Err(denied(authed, share_id, "owner_mismatch"));
    }
    Ok(AuthorizedShare { share, decision })
}

pub async fn view_share_for(
    db: &Db,
    kek: &RootKek,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    share_id: Uuid,
) -> Result<SharedView> {
    let AuthorizedShare { share, decision } =
        authorize_share(db, console, authed, share_id).await?;
    let owner_tenant = authed.tenant();
    let owner_user = UserId::new(share.owner_user_id);
    let Some(stored) = store::read_shared_title(db, owner_tenant, owner_user, &share).await? else {
        return Err(denied(authed, share_id, "session_gone"));
    };
    let title = sealed_read::open_session_title(
        kek,
        owner_tenant,
        owner_user,
        share.session_id,
        stored.title_ct,
        &stored.title_nonce,
    );
    info!(
        event = "share_view",
        viewer = %authed.user(),
        owner = %share.owner_user_id,
        session = %share.session_id,
        share = %share_id,
        export = %share.export_id,
        via = %decision.via,
        "shared chat viewed"
    );
    Ok(SharedView {
        title: title.text,
        shared: true,
        provenance: ShareProvenance {
            owner_display_name: decision.owner_display_name,
            purpose: decision.purpose,
            shared_at: share.created_at,
            expires_at: decision.expires_at.min(share.expires_at),
            via: decision.via,
        },
        sealed_content_unavailable: !title.available,
    })
}

pub async fn share_messages_for(
    db: &Db,
    kek: &RootKek,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    share_id: Uuid,
    query: &MessageListQuery,
) -> Result<Page<SharedMessage>> {
    let size = page_size(query.page_size())?;
    let before = Cursor::parse(query.cursor.as_deref())?;
    let AuthorizedShare { share, decision } =
        authorize_share(db, console, authed, share_id).await?;
    let owner_tenant = authed.tenant();
    let owner_user = UserId::new(share.owner_user_id);
    let window = store::TranscriptWindow {
        before,
        take: i64::from(size) + 1,
    };
    let Some(rows) = store::read_frozen_page(db, owner_tenant, owner_user, &share, window).await?
    else {
        return Err(denied(authed, share_id, "session_gone"));
    };
    let rows = rows
        .into_iter()
        .map(|row| {
            MessageRole::parse(&row.role)
                .map(|role| (role, row))
                .ok_or_else(|| {
                    GatewayError::Internal(anyhow::anyhow!("stored message role is not recognised"))
                })
        })
        .collect::<Result<Vec<_>>>()?;
    let page = page_of(
        rows,
        size,
        |(_, row)| Cursor {
            at: row.created_at,
            id: row.id,
        },
        |(role, row)| {
            let content = sealed_read::open_message_content(
                kek,
                owner_tenant,
                owner_user,
                row.id,
                row.content_ct,
                &row.content_nonce,
            );
            SharedMessage {
                role,
                content: content.text,
                created_at: row.created_at,
                sealed_content_unavailable: !content.available,
            }
        },
    );
    info!(
        event = "share_messages_view",
        viewer = %authed.user(),
        share = %share_id,
        via = %decision.via,
        messages = page.data.len(),
        "shared chat page viewed"
    );
    Ok(Page::new(
        page.data.into_iter().rev().collect(),
        page.next_cursor,
    ))
}

pub async fn revoke_share_for(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<()> {
    let Some(export_id) = store::owned_export(db, authed, session_id).await? else {
        return Ok(());
    };
    match console.delete(export_id, &principal_of(authed)).await {
        Ok(SessionExportDeletion::Deleted | SessionExportDeletion::NotFound) => {
            store::delete_owned(db, authed, export_id).await
        }
        Ok(SessionExportDeletion::LegalHold) => {
            info!(export = %export_id, "share revoked locally; export retained under legal hold");
            store::mark_revoked(db, authed, export_id).await
        }
        Ok(SessionExportDeletion::Refused { .. }) => {
            store::mark_revoked(db, authed, export_id).await?;
            Err(GatewayError::AdminConsoleUnavailable)
        }
        Err(error) => {
            store::mark_revoked(db, authed, export_id).await?;
            Err(error)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShareRelease {
    NotShared,
    Released,
    Held,
}

pub const SHARED_COPY_ON_LEGAL_HOLD: ServiceRefusal = ServiceRefusal::new(
    StatusCode::CONFLICT,
    "legal_hold",
    "This chat's shared copy is on legal hold, so the chat cannot be deleted. Archive it instead.",
);

#[derive(Clone, Copy)]
pub struct ReleaseAudit<'a> {
    pub outbox: &'a AuditOutbox,
    pub scope: SessionDeleteScope,
}

impl ReleaseAudit<'_> {
    fn record(&self, authed: &AuthedUser) -> Result<AuditRecord> {
        AuditRecord::session_delete(&SessionDeleteAuditEvent::new(
            authed.user(),
            self.scope,
            0,
            1,
        ))
    }
}

pub async fn release_export_for_delete(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    export_id: Uuid,
    audit: Option<ReleaseAudit<'_>>,
) -> Result<ShareRelease> {
    let record = audit.map(|audit| audit.record(authed)).transpose()?;
    match console.delete(export_id, &principal_of(authed)).await? {
        SessionExportDeletion::Deleted | SessionExportDeletion::NotFound => {
            let staged = audit
                .zip(record.as_ref())
                .map(|(audit, record)| (audit.outbox, record));
            store::release_owned(db, authed, export_id, staged).await?;
            Ok(ShareRelease::Released)
        }
        SessionExportDeletion::LegalHold => {
            info!(export = %export_id, "chat delete refused; export retained under legal hold");
            Ok(ShareRelease::Held)
        }
        SessionExportDeletion::Refused { .. } => Err(GatewayError::AdminConsoleUnavailable),
    }
}

pub async fn export_on_legal_hold(
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    export_id: Uuid,
) -> Result<bool> {
    let held = console
        .access(export_id, &principal_of(authed))
        .await?
        .is_some_and(|view| view.legal_hold);
    if held {
        info!(export = %export_id, "chat delete refused before any release; export on legal hold");
    }
    Ok(held)
}

pub async fn release_share_for_delete(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
    audit: Option<ReleaseAudit<'_>>,
) -> Result<ShareRelease> {
    match store::owned_export(db, authed, session_id).await? {
        Some(export_id) => release_export_for_delete(db, console, authed, export_id, audit).await,
        None => Ok(ShareRelease::NotShared),
    }
}

pub async fn owned_exports(db: &Db, authed: &AuthedUser) -> Result<Vec<Uuid>> {
    store::owned_exports(db, authed).await
}

pub async fn session_has_share(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<bool> {
    store::session_has_share(db, authed.tenant(), authed.user(), session_id).await
}

pub async fn create_share(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
    body: std::result::Result<Json<CreateShareRequest>, JsonRejection>,
) -> Result<axum::response::Response> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let Json(body) = body.map_err(|_| bad_request("invalid share request body"))?;
    let info = create_share_for(&db, &kek, &admin, &authed, session_id, &body).await?;
    Ok(crate::routes::house_reply::created(
        &format!("/api/v1/shares/{}", info.share_id),
        info,
    ))
}

pub async fn revoke_share(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
) -> Result<StatusCode> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    revoke_share_for(&db, &admin, &authed, session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn view_shared(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(share_id): Path<Uuid>,
) -> Result<Json<Data<SharedView>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    Ok(crate::routes::house_reply::data(
        view_share_for(&db, &kek, &admin, &authed, share_id).await?,
    ))
}

pub async fn shared_messages(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(share_id): Path<Uuid>,
    Query(query): Query<MessageListQuery>,
) -> Result<Json<Page<SharedMessage>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    Ok(Json(
        share_messages_for(&db, &kek, &admin, &authed, share_id, &query).await?,
    ))
}

pub async fn share_audience(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
    headers: HeaderMap,
    Query(query): Query<ShareAudienceQuery>,
) -> Result<Json<Data<ShareAudienceResponse>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let query = validate_audience_query(query.query.as_deref())?;
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or(GatewayError::Unauthenticated)?;
    Ok(crate::routes::house_reply::data(
        admin.session_export_audience(authorization, &query).await?,
    ))
}
