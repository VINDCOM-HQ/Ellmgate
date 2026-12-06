use axum::Json;
use axum::extract::State;
use ellmgate_gateway_api::common::Data;
use ellmgate_gateway_api::sealed_content::{
    PurgeUnavailableRequest, ResealTitleRequest, SealedTitle,
};
use uuid::Uuid;

use crate::admin::SessionCryptoAction;
use crate::auth::AuthedUser;
use crate::error::{GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license, extract_caller_meta};
use crate::routes::house_reply::data;
use crate::sealed_content_ops::{
    SealedContentPurgeResult, SealedContentReport, affected_session_ids_from_report,
    purge_unavailable_sessions, reseal_session_title, scan_user_sealed_content,
};
use crate::session_crypto_audit::audit_session_crypto;

pub async fn report(
    authed: AuthedUser,
    State(crate::state::TurnDeps {
        db,
        kek,
        admin,
        trusted_proxies,
        ..
    }): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
) -> Result<Json<Data<SealedContentReport>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    let report = scan_user_sealed_content(&db, &kek, authed.tenant(), authed.user()).await?;
    audit_session_crypto(
        &admin,
        crate::session_crypto_audit::SessionCryptoAudit {
            subject_user: authed.user(),
            actor_user: authed.user(),
            request_id,
            action: SessionCryptoAction::Scan,
            initiated_by: "user",
            operator_email: authed.email().map(str::to_string),
            caller: Some(&caller),
            reason: None,
            report: Some(&report),
            sessions_purged: 0,
            purged_session_ids: &[],
        },
    )
    .await;
    Ok(data(report))
}

pub async fn purge(
    authed: AuthedUser,
    State(crate::state::TurnDeps {
        db,
        kek,
        admin,
        trusted_proxies,
        ..
    }): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
    Json(body): Json<PurgeUnavailableRequest>,
) -> Result<Json<Data<SealedContentPurgeResult>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    let report = scan_user_sealed_content(&db, &kek, authed.tenant(), authed.user()).await?;
    let affected = affected_session_ids_from_report(&report);
    if affected.is_empty() {
        return Ok(data(SealedContentPurgeResult {
            sessions_purged: 0,
            purged_session_ids: Vec::new(),
            session_ids_truncated: false,
        }));
    }

    let targets = if body.purge_all_unavailable {
        affected
    } else if body.session_ids.is_empty() {
        return Err(GatewayError::BadRequest(
            "session_ids required unless purge_all_unavailable is true".into(),
        ));
    } else {
        let allowed: std::collections::HashSet<Uuid> = affected.into_iter().collect();
        let mut selected = Vec::new();
        for id in body.session_ids {
            if allowed.contains(&id) {
                selected.push(id);
            }
        }
        if selected.is_empty() {
            return Err(GatewayError::BadRequest(
                "no requested sessions are sealed-unavailable".into(),
            ));
        }
        selected
    };

    let result = purge_unavailable_sessions(&db, authed.tenant(), authed.user(), &targets).await?;

    audit_session_crypto(
        &admin,
        crate::session_crypto_audit::SessionCryptoAudit {
            subject_user: authed.user(),
            actor_user: authed.user(),
            request_id,
            action: SessionCryptoAction::Purge,
            initiated_by: "user",
            operator_email: authed.email().map(str::to_string),
            caller: Some(&caller),
            reason: body.reason,
            report: Some(&report),
            sessions_purged: result.sessions_purged,
            purged_session_ids: &result.purged_session_ids,
        },
    )
    .await;

    Ok(data(result))
}

pub async fn reseal_title(
    authed: AuthedUser,
    State(crate::state::TurnDeps {
        db,
        kek,
        admin,
        trusted_proxies,
        ..
    }): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
    axum::extract::Path(session_id): axum::extract::Path<Uuid>,
    Json(body): Json<ResealTitleRequest>,
) -> Result<Json<Data<SealedTitle>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    reseal_session_title(
        &db,
        &kek,
        authed.tenant(),
        authed.user(),
        session_id,
        &body.title,
    )
    .await?;

    audit_session_crypto(
        &admin,
        crate::session_crypto_audit::SessionCryptoAudit {
            subject_user: authed.user(),
            actor_user: authed.user(),
            request_id,
            action: SessionCryptoAction::ResealTitle,
            initiated_by: "user",
            operator_email: authed.email().map(str::to_string),
            caller: Some(&caller),
            reason: Some("title_reseal".into()),
            report: None,
            sessions_purged: 0,
            purged_session_ids: std::slice::from_ref(&session_id),
        },
    )
    .await;

    Ok(data(SealedTitle { title: body.title }))
}
