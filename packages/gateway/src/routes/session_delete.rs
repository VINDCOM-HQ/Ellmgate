use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use tracing::warn;
use uuid::Uuid;

use crate::admin::{AdminClient, SessionDeleteAuditEvent, SessionDeleteScope};
use crate::audit_outbox::{AuditOutboxHandle, AuditRecord};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::db::Db;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license};
use crate::routes::shared::{
    self, ReleaseAudit, SHARED_COPY_ON_LEGAL_HOLD, ShareConsole, ShareRelease,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeleteTally {
    pub sessions_deleted: u64,
    pub shared_copies_removed: u64,
}

fn copies_removed(release: ShareRelease) -> Result<u64> {
    match release {
        ShareRelease::NotShared => Ok(0),
        ShareRelease::Released => Ok(1),
        ShareRelease::Held => Err(GatewayError::Refused(SHARED_COPY_ON_LEGAL_HOLD)),
    }
}

struct DeleteAudit<'a> {
    outbox: &'a AuditOutboxHandle,
    scope: SessionDeleteScope,
}

impl<'a> DeleteAudit<'a> {
    fn release(&self) -> Option<ReleaseAudit<'a>> {
        self.outbox.get().map(|outbox| ReleaseAudit {
            outbox,
            scope: self.scope,
        })
    }
}

async fn delete_rows(
    db: &Db,
    authed: &AuthedUser,
    session: Option<Uuid>,
    audit: &DeleteAudit<'_>,
) -> Result<u64> {
    let mut scoped = db.scope(authed).await?;
    let result = match session {
        Some(session_id) => {
            sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
                .bind(session_id)
                .execute(scoped.tx().as_mut())
                .await?
        }
        None => {
            sqlx::query("DELETE FROM chat_sessions")
                .execute(scoped.tx().as_mut())
                .await?
        }
    };
    let deleted = result.rows_affected();
    let staged = match audit.outbox.get().filter(|_| deleted > 0) {
        Some(outbox) => {
            let event = SessionDeleteAuditEvent::new(authed.user(), audit.scope, deleted, 0);
            outbox
                .stage_in(&mut scoped, &AuditRecord::session_delete(&event)?)
                .await?;
            Some(outbox)
        }
        None => None,
    };
    scoped.commit().await?;
    if let Some(outbox) = staged {
        outbox.wake();
    }
    Ok(deleted)
}

async fn session_visible(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<bool> {
    let mut scoped = db.scope(authed).await?;
    let visible: Option<Uuid> = sqlx::query_scalar("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .fetch_optional(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;
    Ok(visible.is_some())
}

async fn refuse_bot_delete_of_shared(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<()> {
    if !session_visible(db, authed, session_id).await? {
        return Err(GatewayError::NotFound);
    }
    if shared::session_has_share(db, authed, session_id).await? {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    Ok(())
}

async fn release_before_delete(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
    audit: &DeleteAudit<'_>,
) -> Result<u64> {
    if authed.delegation().is_some() {
        refuse_bot_delete_of_shared(db, authed, session_id).await?;
        return Ok(0);
    }
    copies_removed(
        shared::release_share_for_delete(db, console, authed, session_id, audit.release()).await?,
    )
}

pub async fn delete_session_for(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
    outbox: &AuditOutboxHandle,
) -> Result<DeleteTally> {
    let audit = DeleteAudit {
        outbox,
        scope: SessionDeleteScope::One,
    };
    let shared_copies_removed =
        release_before_delete(db, console, authed, session_id, &audit).await?;
    if delete_rows(db, authed, Some(session_id), &audit).await? == 0 {
        return Err(GatewayError::NotFound);
    }
    Ok(DeleteTally {
        sessions_deleted: 1,
        shared_copies_removed,
    })
}

async fn refuse_if_any_share_is_held(
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    exports: &[Uuid],
) -> Result<()> {
    for export_id in exports {
        if shared::export_on_legal_hold(console, authed, *export_id).await? {
            return Err(GatewayError::Refused(SHARED_COPY_ON_LEGAL_HOLD));
        }
    }
    Ok(())
}

async fn release_every_share(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    audit: &DeleteAudit<'_>,
) -> Result<u64> {
    let exports = shared::owned_exports(db, authed).await?;
    refuse_if_any_share_is_held(console, authed, &exports).await?;
    let mut removed = 0;
    for export_id in exports {
        let release =
            shared::release_export_for_delete(db, console, authed, export_id, audit.release())
                .await?;
        removed += copies_removed(release)?;
    }
    Ok(removed)
}

pub async fn delete_all_sessions_for(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    outbox: &AuditOutboxHandle,
) -> Result<DeleteTally> {
    if authed.delegation().is_some() {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    let audit = DeleteAudit {
        outbox,
        scope: SessionDeleteScope::All,
    };
    let shared_copies_removed = release_every_share(db, console, authed, &audit).await?;
    let sessions_deleted = delete_rows(db, authed, None, &audit).await?;
    Ok(DeleteTally {
        sessions_deleted,
        shared_copies_removed,
    })
}

pub fn delete_audit_event(
    authed: &AuthedUser,
    scope: SessionDeleteScope,
    tally: DeleteTally,
) -> SessionDeleteAuditEvent {
    SessionDeleteAuditEvent::new(
        authed.user(),
        scope,
        tally.sessions_deleted,
        tally.shared_copies_removed,
    )
}

pub async fn record_delete(admin: &dyn AdminClient, event: SessionDeleteAuditEvent) {
    if let Err(error) = admin.post_session_delete_audit(event).await {
        warn!(
            event = "session_delete_audit",
            error = %error,
            "a chat delete could not be audited"
        );
    }
}

pub async fn delete_one(
    authed: AuthContext,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    State(outbox): State<AuditOutboxHandle>,
    Path(session_id): Path<Uuid>,
) -> Result<StatusCode> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let tally = delete_session_for(&db, &admin, &authed, session_id, &outbox).await?;
    if outbox.get().is_none() {
        record_delete(
            admin.as_ref(),
            delete_audit_event(&authed, SessionDeleteScope::One, tally),
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_all(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    State(outbox): State<AuditOutboxHandle>,
) -> Result<StatusCode> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let tally = delete_all_sessions_for(&db, &admin, &authed, &outbox).await?;
    if tally.sessions_deleted > 0 && outbox.get().is_none() {
        record_delete(
            admin.as_ref(),
            delete_audit_event(&authed, SessionDeleteScope::All, tally),
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
#[path = "session_delete_tests.rs"]
mod tests;
