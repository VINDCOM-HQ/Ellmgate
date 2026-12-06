use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::Query;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::Response;
use ellmgate_gateway_api::common::{Data, Page};
use ellmgate_gateway_api::sessions::{
    CreateSessionRequest, SessionListQuery, SessionSummary, SummarizeResult,
    SummarizeSessionRequest,
};
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::SessionId;
use crate::providers::Attachment;
use crate::routes::chat::model_availability::{
    RefusalContext, RequestedModel, entitled_model_or_refuse,
};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::routes::chat::{enforce_active, enforce_license, extract_caller_meta};
use crate::routes::house_reply::{Cursor, created, data, page_of, page_size};
use crate::sealed_read;

pub use super::session_messages::{list_messages, load_session_messages};
pub use super::session_update::update;
use crate::session_compaction;

pub(super) fn row_to_summary(
    row: SessionRow,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
) -> SessionSummary {
    let title = sealed_read::open_session_title(
        kek,
        authed.tenant(),
        authed.user(),
        row.id,
        row.title_ct,
        &row.title_nonce,
    );
    let (tags, tags_available) = sealed_read::open_session_tags(
        kek,
        authed.tenant(),
        authed.user(),
        row.id,
        row.tags_ct,
        row.tags_nonce,
    );
    let sealed_content_unavailable = !title.available || !tags_available;
    SessionSummary {
        id: row.id,
        title: title.text,
        tags,
        model_id: row.model_id,
        provider_id: row.provider_id,
        active_leaf_id: row.active_leaf_id,
        archived_at: row.archived_at,
        folder_id: row.folder_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        sealed_content_unavailable,
    }
}

type SealedAttachmentRow = (Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>, String);

pub async fn create(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    Json(body): Json<CreateSessionRequest>,
) -> Result<Response> {
    let title = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("New chat")
        .to_string();

    let sealed = crypto::seal(
        &kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::SESSION_TITLE,
        title.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let mut scoped = db.scope(&authed).await?;
    let row: SessionRow = sqlx::query_as(
        "INSERT INTO chat_sessions (
             tenant_id, user_id, title_ct, title_nonce,
             persona_id, model_id, provider_id, bot_host_id, history_owner
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, title_ct, title_nonce, tags_ct, tags_nonce, model_id, provider_id, active_leaf_id, archived_at, folder_id, created_at, updated_at",
    )
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(body.persona_id)
    .bind(body.model_id)
    .bind(body.provider_id)
    .bind(crate::routes::chat::persist::bot_origin(&authed))
    .bind(crate::routes::chat::turn_history::HistoryOwner::Server.as_str())
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;

    let summary = row_to_summary(row, &kek, &authed);
    Ok(created(
        &format!("/api/v1/sessions/{}", summary.id),
        summary,
    ))
}

pub async fn list(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Query(query): Query<SessionListQuery>,
) -> Result<Json<Page<SessionSummary>>> {
    let size = page_size(query.page_size())?;
    let after = Cursor::parse(query.cursor.as_deref())?;
    crate::session_retention::spawn_sweep(db.clone(), admin, authed.tenant(), None);
    let mut scoped = db.scope(&authed).await?;

    let rows = sqlx::query_as::<_, SessionRow>(
        "SELECT id, title_ct, title_nonce, tags_ct, tags_nonce, model_id, provider_id, active_leaf_id, archived_at, folder_id, created_at, updated_at
         FROM chat_sessions
         WHERE ($1::timestamptz IS NULL OR (updated_at, id) < ($1, $2))
         ORDER BY updated_at DESC, id DESC
         LIMIT $3",
    )
    .bind(after.map(|cursor| cursor.at))
    .bind(after.map(|cursor| cursor.id))
    .bind(i64::from(size) + 1)
    .fetch_all(scoped.tx().as_mut())
    .await?;

    scoped.commit().await?;

    Ok(Json(page_of(
        rows,
        size,
        |row| Cursor {
            at: row.updated_at,
            id: row.id,
        },
        |row| row_to_summary(row, &kek, &authed),
    )))
}

pub async fn get(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    Path(session_id): Path<Uuid>,
) -> Result<Json<Data<SessionSummary>>> {
    let _sid = SessionId::new(session_id);
    let mut scoped = db.scope(&authed).await?;

    let row = sqlx::query_as::<_, SessionRow>(
        "SELECT id, title_ct, title_nonce, tags_ct, tags_nonce, model_id, provider_id, active_leaf_id, archived_at, folder_id, created_at, updated_at
         FROM chat_sessions
         WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?
    .ok_or(GatewayError::NotFound)?;

    scoped.commit().await?;

    Ok(data(row_to_summary(row, &kek, &authed)))
}

pub async fn delete_one(
    authed: AuthContext,
    State(db): State<Db>,
    Path(session_id): Path<Uuid>,
) -> Result<StatusCode> {
    let mut scoped = db.scope(&authed).await?;
    let result = sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;

    if result.rows_affected() == 0 {
        return Err(GatewayError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_all(authed: AuthedUser, State(db): State<Db>) -> Result<StatusCode> {
    let mut scoped = db.scope(&authed).await?;
    sqlx::query("DELETE FROM chat_sessions")
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

fn sanitize_header_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() && *c != '"' && *c != '\\')
        .collect();
    if cleaned.is_empty() {
        "attachment".to_string()
    } else {
        cleaned
    }
}

fn attachment_disposition(mime: &str, filename: &str) -> String {
    if Attachment::is_inert_raster_image(mime) {
        "inline".to_string()
    } else {
        format!(
            "attachment; filename=\"{}\"",
            sanitize_header_filename(filename)
        )
    }
}

pub async fn get_attachment(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    Path((session_id, message_id, attachment_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response> {
    let mut scoped = db.scope(&authed).await?;
    let row: Option<SealedAttachmentRow> = sqlx::query_as(
        "SELECT a.data_ct, a.data_nonce, a.filename_ct, a.filename_nonce, a.mime
         FROM chat_message_attachments a
         JOIN chat_messages m ON m.id = a.message_id
         WHERE a.id = $1 AND a.message_id = $2 AND m.session_id = $3",
    )
    .bind(attachment_id)
    .bind(message_id)
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;

    let (data_ct, data_nonce, filename_ct, filename_nonce, mime) =
        row.ok_or(GatewayError::NotFound)?;

    let bytes = sealed_read::open_attachment_bytes(
        &kek,
        authed.tenant(),
        authed.user(),
        attachment_id,
        data_ct,
        &data_nonce,
    )
    .ok_or(GatewayError::NotFound)?;

    let filename = sealed_read::open_attachment_filename(
        &kek,
        authed.tenant(),
        authed.user(),
        attachment_id,
        filename_ct,
        &filename_nonce,
    );

    let disposition = attachment_disposition(&mime, &filename.text);

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, &mime)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .body(Body::from(bytes))
        .map_err(|e| GatewayError::Internal(anyhow::anyhow!("attachment response: {e}")))
}

pub(super) const SESSION_COLUMNS: &str = "id, title_ct, title_nonce, tags_ct, tags_nonce, model_id, provider_id, active_leaf_id, archived_at, folder_id, created_at, updated_at";

#[derive(sqlx::FromRow)]
pub(super) struct SessionRow {
    id: Uuid,
    title_ct: Vec<u8>,
    title_nonce: Vec<u8>,
    tags_ct: Option<Vec<u8>>,
    tags_nonce: Option<Vec<u8>>,
    model_id: Option<String>,
    provider_id: Option<String>,
    active_leaf_id: Option<Uuid>,
    archived_at: Option<chrono::DateTime<chrono::Utc>>,
    folder_id: Option<Uuid>,
    created_at: chrono::DateTime<chrono::Utc>,
    updated_at: chrono::DateTime<chrono::Utc>,
}

pub async fn summarize(
    authed: AuthContext,
    State(crate::state::TurnDeps {
        db,
        kek,
        admin,
        providers,
        rate_limiter,
        trusted_proxies,
        ..
    }): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
    Path(session_id): Path<Uuid>,
    Json(body): Json<SummarizeSessionRequest>,
) -> Result<Json<Data<SummarizeResult>>> {
    let started = std::time::Instant::now();
    let _sid = SessionId::new(session_id);
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let selected = entitled_model_or_refuse(
        &RefusalContext {
            admin: &admin,
            authed: &authed,
            providers: providers.as_ref(),
            caller: &caller,
            request_id: Uuid::now_v7(),
            session_id: Some(session_id),
            surface: RequestLogSurface::SessionSummarize,
            started,
            wire_user_hash: None,
        },
        &RequestedModel {
            model: &body.model_id,
            provider_id: Some(&body.provider_id),
        },
    )
    .await?;
    let policy = crate::context_policy::for_turn(
        crate::context_policy::shared(),
        admin.as_ref(),
        authed.tenant(),
    )
    .await;
    let content_scanner =
        crate::routes::chat::resolve_content_scanner(&admin, &rate_limiter, &authed).await?;

    let result = session_compaction::compact_session(session_compaction::CompactSessionInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: admin.as_ref(),
        providers: &providers,
        session_id,
        model: &selected,
        compaction_model: policy.compaction_model.as_ref(),
        content_scanner: content_scanner.as_deref(),
        auto: body.auto,
        threshold: session_compaction::compaction_threshold(&policy),
        request_log_surface: RequestLogSurface::SessionSummarize,
    })
    .await?;

    Ok(data(result))
}

#[cfg(test)]
mod tests {
    use super::attachment_disposition;

    #[test]
    fn raster_images_served_inline() {
        for mime in [
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/gif",
            "image/webp",
        ] {
            assert_eq!(
                attachment_disposition(mime, "pic.png"),
                "inline",
                "{mime} should be served inline"
            );
        }
    }

    #[test]
    fn svg_and_markup_forced_to_download() {
        for mime in ["image/svg+xml", "text/html", "image/avif", "image/heic"] {
            let disp = attachment_disposition(mime, "evil.svg");
            assert!(
                disp.starts_with("attachment;"),
                "{mime} must be forced to download, got {disp}"
            );
        }
    }

    #[test]
    fn download_disposition_sanitizes_filename_header() {
        let disp = attachment_disposition("application/pdf", "a\"b\r\nX: y.pdf");
        assert_eq!(disp, "attachment; filename=\"abX: y.pdf\"");
    }
}
