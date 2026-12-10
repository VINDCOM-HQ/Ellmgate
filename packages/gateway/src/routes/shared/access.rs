use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use ellmgate_gateway_api::common::Data;
use ellmgate_gateway_api::share::{ShareAccess, SharePolicyView, UpdateShareRequest};
use gateway_core::service_refusal::ServiceRefusal;
use gateway_core::session_export::{
    SessionExportAudienceChange, SessionExportAudienceView, SessionExportStatus,
};
use tracing::info;
use uuid::Uuid;

use super::{ShareConsole, bad_request, principal_of, store};
use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::db::Db;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license};

pub const SHARE_AUDIENCE_ON_LEGAL_HOLD: ServiceRefusal = ServiceRefusal::new(
    StatusCode::CONFLICT,
    "legal_hold",
    "This chat's shared copy is on legal hold, so who can open it cannot be changed.",
);

fn refuse_bot(authed: &AuthedUser) -> Result<()> {
    if authed.delegation().is_some() {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    Ok(())
}

pub fn validate_update_body(body: &UpdateShareRequest) -> Result<()> {
    if !body.grants.within_limits() {
        return Err(bad_request("the audience has too many entries"));
    }
    if body.grants.is_empty() {
        return Err(bad_request(
            "choose at least one person, role or department, or stop sharing instead",
        ));
    }
    Ok(())
}

async fn retire(db: &Db, authed: &AuthedUser, export_id: Uuid) -> Result<ShareAccess> {
    store::mark_revoked(db, authed, export_id).await?;
    Err(GatewayError::NotFound)
}

async fn access_of(
    db: &Db,
    authed: &AuthedUser,
    share: &store::OwnedShare,
    view: SessionExportAudienceView,
) -> Result<ShareAccess> {
    if view.status != SessionExportStatus::Live {
        return retire(db, authed, share.export_id).await;
    }
    Ok(ShareAccess {
        share_id: share.id,
        export_id: share.export_id,
        purpose: view.purpose,
        shared_at: share.created_at,
        expires_at: view.expires_at.min(share.expires_at),
        legal_hold: view.legal_hold,
        audience: view.audience,
    })
}

async fn live_share(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<store::OwnedShare> {
    store::owned_live_share(db, authed, session_id, crate::clock::now())
        .await?
        .ok_or(GatewayError::NotFound)
}

pub async fn share_access_for(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<ShareAccess> {
    refuse_bot(authed)?;
    let share = live_share(db, authed, session_id).await?;
    let view = console
        .access(share.export_id, &principal_of(authed))
        .await?
        .ok_or(GatewayError::NotFound)?;
    access_of(db, authed, &share, view).await
}

pub async fn update_share_access_for(
    db: &Db,
    console: &dyn ShareConsole,
    authed: &AuthedUser,
    session_id: Uuid,
    body: &UpdateShareRequest,
) -> Result<ShareAccess> {
    refuse_bot(authed)?;
    validate_update_body(body)?;
    let share = live_share(db, authed, session_id).await?;
    match console
        .update_access(share.export_id, &principal_of(authed), &body.grants)
        .await?
    {
        SessionExportAudienceChange::Updated(view) => {
            let access = access_of(db, authed, &share, view).await?;
            info!(
                event = "share_audience_updated",
                owner = %authed.user(),
                session = %session_id,
                share = %share.id,
                export = %share.export_id,
                entries = access.audience.len(),
                "chat share audience updated"
            );
            Ok(access)
        }
        SessionExportAudienceChange::NotFound => Err(GatewayError::NotFound),
        SessionExportAudienceChange::LegalHold => {
            Err(GatewayError::Refused(SHARE_AUDIENCE_ON_LEGAL_HOLD))
        }
        SessionExportAudienceChange::Inactive => retire(db, authed, share.export_id).await,
    }
}

pub async fn share_access(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
) -> Result<Json<Data<ShareAccess>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    Ok(crate::routes::house_reply::data(
        share_access_for(&db, &admin, &authed, session_id).await?,
    ))
}

pub async fn update_share_access(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
    body: std::result::Result<Json<UpdateShareRequest>, JsonRejection>,
) -> Result<Json<Data<ShareAccess>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let Json(body) = body.map_err(|_| bad_request("invalid share update body"))?;
    Ok(crate::routes::house_reply::data(
        update_share_access_for(&db, &admin, &authed, session_id, &body).await?,
    ))
}

pub async fn share_policy(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
    headers: HeaderMap,
) -> Result<Json<Data<SharePolicyView>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or(GatewayError::Unauthenticated)?;
    let policy = admin.session_export_policy(authorization).await?;
    Ok(crate::routes::house_reply::data(SharePolicyView::from(
        policy,
    )))
}
