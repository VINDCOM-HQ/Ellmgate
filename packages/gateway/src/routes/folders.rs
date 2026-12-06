use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use ellmgate_gateway_api::common::{Data, Page};
use ellmgate_gateway_api::folders::{FolderListQuery, FolderRequest, FolderView};
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license};
use crate::routes::house_reply::{Cursor, created, data, page_of, page_size};
use crate::sealed_read;

const MAX_FOLDER_NAME: usize = 100;

#[derive(sqlx::FromRow)]
struct FolderRow {
    id: Uuid,
    name_ct: Vec<u8>,
    name_nonce: Vec<u8>,
    created_at: chrono::DateTime<chrono::Utc>,
}

fn row_to_view(row: FolderRow, kek: &Arc<RootKek>, authed: &AuthedUser) -> FolderView {
    let name = sealed_read::open_folder_name(
        kek,
        authed.tenant(),
        authed.user(),
        row.id,
        row.name_ct,
        &row.name_nonce,
    );
    FolderView {
        id: row.id,
        name: name.text,
        created_at: row.created_at,
        sealed_content_unavailable: !name.available,
    }
}

fn seal_name(name: &str, kek: &Arc<RootKek>, authed: &AuthedUser) -> Result<crypto::Sealed> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(GatewayError::BadRequest(
            "folder name must not be empty".into(),
        ));
    }
    if trimmed.chars().count() > MAX_FOLDER_NAME {
        return Err(GatewayError::BadRequest(
            "folder name too long (max 100 chars)".into(),
        ));
    }
    crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::FOLDER_NAME,
        trimmed.as_bytes(),
    )
    .map_err(GatewayError::Internal)
}

pub async fn list(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    Query(query): Query<FolderListQuery>,
) -> Result<Json<Page<FolderView>>> {
    let size = page_size(query.page_size())?;
    let after = Cursor::parse(query.cursor.as_deref())?;
    let mut scoped = db.scope(&authed).await?;
    let rows = sqlx::query_as::<_, FolderRow>(
        "SELECT id, name_ct, name_nonce, created_at FROM chat_folders
         WHERE ($1::timestamptz IS NULL OR (created_at, id) > ($1, $2))
         ORDER BY created_at ASC, id ASC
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
            at: row.created_at,
            id: row.id,
        },
        |row| row_to_view(row, &kek, &authed),
    )))
}

pub async fn create(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Json(body): Json<FolderRequest>,
) -> Result<Response> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let sealed = seal_name(&body.name, &kek, &authed)?;

    let mut scoped = db.scope(&authed).await?;
    let row: FolderRow = sqlx::query_as(
        "INSERT INTO chat_folders (tenant_id, user_id, name_ct, name_nonce)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name_ct, name_nonce, created_at",
    )
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    let view = row_to_view(row, &kek, &authed);
    Ok(created(&format!("/api/v1/folders/{}", view.id), view))
}

pub async fn rename(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(folder_id): Path<Uuid>,
    Json(body): Json<FolderRequest>,
) -> Result<Json<Data<FolderView>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let sealed = seal_name(&body.name, &kek, &authed)?;

    let mut scoped = db.scope(&authed).await?;
    let row = sqlx::query_as::<_, FolderRow>(
        "UPDATE chat_folders SET name_ct = $1, name_nonce = $2, updated_at = now()
         WHERE id = $3
         RETURNING id, name_ct, name_nonce, created_at",
    )
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(folder_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    let row = row.ok_or(GatewayError::NotFound)?;
    Ok(data(row_to_view(row, &kek, &authed)))
}

pub async fn delete_one(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(folder_id): Path<Uuid>,
) -> Result<StatusCode> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let mut scoped = db.scope(&authed).await?;
    let result = sqlx::query("DELETE FROM chat_folders WHERE id = $1")
        .bind(folder_id)
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;
    if result.rows_affected() == 0 {
        return Err(GatewayError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}
