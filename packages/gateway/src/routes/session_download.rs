use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use chrono::SecondsFormat;
use ellmgate_gateway_api::common::{Data, Instant};
use ellmgate_gateway_api::sessions::{MessageRole, SessionDownload, SessionDownloadFormat};
use gateway_core::service_refusal::ServiceRefusal;
use tracing::info;
use uuid::Uuid;

use crate::admin::{AdminClient, SessionDownloadAuditEvent};
use crate::auth::AuthedUser;
use crate::crypto::RootKek;
use crate::db::{Db, ScopedDb};
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::ratelimit::RateLimiter;
use crate::routes::chat::{enforce_active, enforce_license};
use crate::sealed_read;

const FALLBACK_TITLE: &str = "Conversation";
const DOWNLOAD_RATE_OPERATION: &str = "chat_download";

pub const MAX_DOWNLOAD_MESSAGES: i64 = 5_000;
pub const MAX_DOWNLOAD_BYTES: usize = 8 * 1024 * 1024;
pub const DOWNLOADS_PER_USER_PER_MINUTE: u32 = 10;

pub const CHAT_DOWNLOAD_DISABLED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::FORBIDDEN,
    "chat_download_disabled",
    "Your organisation's policy does not allow downloading chats.",
);

pub const CHAT_DOWNLOAD_TOO_LARGE: ServiceRefusal = ServiceRefusal::new(
    StatusCode::PAYLOAD_TOO_LARGE,
    "chat_download_too_large",
    "This chat is too large to download as one file.",
);

const ACTIVE_PATH_SIZE: &str = "WITH RECURSIVE path AS (
         SELECT id, parent_id, octet_length(content_ct) AS bytes, 1::bigint AS depth
         FROM chat_messages WHERE id = $1 AND session_id = $2
         UNION ALL
         SELECT m.id, m.parent_id, octet_length(m.content_ct), p.depth + 1
         FROM chat_messages m JOIN path p ON m.id = p.parent_id
         WHERE m.session_id = $2 AND p.depth <= $3::bigint
     )
     SELECT count(*) AS messages, coalesce(sum(bytes), 0)::bigint AS bytes FROM path";

const ACTIVE_PATH_ROWS: &str = "WITH RECURSIVE path AS (
         SELECT id, parent_id, role, content_ct, content_nonce, model_id, 1::bigint AS depth
         FROM chat_messages WHERE id = $1 AND session_id = $2
         UNION ALL
         SELECT m.id, m.parent_id, m.role, m.content_ct, m.content_nonce, m.model_id, p.depth + 1
         FROM chat_messages m JOIN path p ON m.id = p.parent_id
         WHERE m.session_id = $2 AND p.depth < $3::bigint
     )
     SELECT id, role, content_ct, content_nonce, model_id FROM path ORDER BY depth DESC";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadMessage {
    pub role: MessageRole,
    pub model_id: Option<String>,
    pub content: String,
    pub sealed_content_unavailable: bool,
}

#[derive(sqlx::FromRow)]
struct PathSize {
    messages: i64,
    bytes: i64,
}

impl PathSize {
    fn within_limits(&self) -> bool {
        self.messages <= MAX_DOWNLOAD_MESSAGES
            && usize::try_from(self.bytes).is_ok_and(|bytes| bytes <= MAX_DOWNLOAD_BYTES)
    }
}

#[derive(sqlx::FromRow)]
struct PathRow {
    id: Uuid,
    role: String,
    content_ct: Vec<u8>,
    content_nonce: Vec<u8>,
    model_id: Option<String>,
}

struct StoredChat {
    title_ct: Vec<u8>,
    title_nonce: Vec<u8>,
    path: Vec<PathRow>,
}

fn one_line(raw: &str) -> String {
    raw.chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn heading(message: &DownloadMessage) -> String {
    match message.role {
        MessageRole::User => "## You".to_string(),
        MessageRole::System => "## System".to_string(),
        MessageRole::Assistant => match message
            .model_id
            .as_deref()
            .map(one_line)
            .filter(|model| !model.is_empty())
        {
            Some(model) => format!("## Assistant ({model})"),
            None => "## Assistant".to_string(),
        },
    }
}

#[must_use]
pub fn download_title(raw: &str) -> String {
    let title = one_line(raw);
    if title.is_empty() {
        FALLBACK_TITLE.to_string()
    } else {
        title
    }
}

#[must_use]
pub fn render_markdown(title: &str, exported_at: Instant, messages: &[DownloadMessage]) -> String {
    let stamp = exported_at.to_rfc3339_opts(SecondsFormat::Secs, true);
    let header = [
        format!("# {title}"),
        String::new(),
        format!("_Exported {stamp}_"),
        String::new(),
    ];
    let body = messages.iter().flat_map(|message| {
        [
            heading(message),
            String::new(),
            message.content.trim().to_string(),
            String::new(),
        ]
    });
    header
        .into_iter()
        .chain(body)
        .collect::<Vec<_>>()
        .join("\n")
}

fn refuse_bot(authed: &AuthedUser) -> Result<()> {
    if authed.delegation().is_some() {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    Ok(())
}

fn too_large(authed: &AuthedUser, session_id: Uuid, stage: &'static str) -> GatewayError {
    info!(
        event = "chat_download_refused",
        owner = %authed.user(),
        session = %session_id,
        reason = "too_large",
        stage,
        "chat download refused"
    );
    GatewayError::Refused(CHAT_DOWNLOAD_TOO_LARGE)
}

pub async fn ensure_download_allowed(admin: &dyn AdminClient, authorization: &str) -> Result<()> {
    if admin
        .session_export_policy(authorization)
        .await?
        .owner_can_download
    {
        Ok(())
    } else {
        Err(GatewayError::Refused(CHAT_DOWNLOAD_DISABLED))
    }
}

pub async fn limit_downloads(rate_limiter: &RateLimiter, authed: &AuthedUser) -> Result<()> {
    rate_limiter
        .check_web_operation(
            authed.tenant(),
            &authed.user().to_string(),
            DOWNLOAD_RATE_OPERATION,
            DOWNLOADS_PER_USER_PER_MINUTE,
        )
        .await
}

async fn active_leaf(
    scoped: &mut ScopedDb<'_>,
    session_id: Uuid,
    pointer: Option<Uuid>,
) -> Result<Option<Uuid>> {
    if pointer.is_some() {
        return Ok(pointer);
    }
    Ok(sqlx::query_scalar(
        "SELECT id FROM chat_messages WHERE session_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?)
}

async fn read_active_path(
    scoped: &mut ScopedDb<'_>,
    session_id: Uuid,
    leaf: Uuid,
) -> Result<Option<Vec<PathRow>>> {
    let size: PathSize = sqlx::query_as(ACTIVE_PATH_SIZE)
        .bind(leaf)
        .bind(session_id)
        .bind(MAX_DOWNLOAD_MESSAGES)
        .fetch_one(scoped.tx().as_mut())
        .await?;
    if !size.within_limits() {
        return Ok(None);
    }
    Ok(Some(
        sqlx::query_as(ACTIVE_PATH_ROWS)
            .bind(leaf)
            .bind(session_id)
            .bind(MAX_DOWNLOAD_MESSAGES)
            .fetch_all(scoped.tx().as_mut())
            .await?,
    ))
}

async fn read_owned_chat(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<StoredChat> {
    let mut scoped = db.scope(authed).await?;
    let session: Option<(Vec<u8>, Vec<u8>, Option<Uuid>)> = sqlx::query_as(
        "SELECT title_ct, title_nonce, active_leaf_id FROM chat_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    let Some((title_ct, title_nonce, pointer)) = session else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };
    let path = match active_leaf(&mut scoped, session_id, pointer).await? {
        Some(leaf) => read_active_path(&mut scoped, session_id, leaf).await?,
        None => Some(Vec::new()),
    };
    let Some(path) = path else {
        scoped.rollback().await?;
        return Err(too_large(authed, session_id, "stored"));
    };
    scoped.commit().await?;
    Ok(StoredChat {
        title_ct,
        title_nonce,
        path,
    })
}

fn open_path(
    kek: &RootKek,
    authed: &AuthedUser,
    path: Vec<PathRow>,
) -> Result<Vec<DownloadMessage>> {
    path.into_iter()
        .map(|row| {
            let role = MessageRole::parse(&row.role).ok_or_else(|| {
                GatewayError::Internal(anyhow::anyhow!("stored message role is not recognised"))
            })?;
            let content = sealed_read::open_message_content(
                kek,
                authed.tenant(),
                authed.user(),
                row.id,
                row.content_ct,
                &row.content_nonce,
            );
            Ok(DownloadMessage {
                role,
                model_id: row.model_id,
                content: content.text,
                sealed_content_unavailable: !content.available,
            })
        })
        .collect()
}

pub async fn build_download(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    session_id: Uuid,
    exported_at: Instant,
) -> Result<SessionDownload> {
    let stored = read_owned_chat(db, authed, session_id).await?;
    let title = sealed_read::open_session_title(
        kek,
        authed.tenant(),
        authed.user(),
        session_id,
        stored.title_ct,
        &stored.title_nonce,
    );
    let messages = open_path(kek, authed, stored.path)?;
    let message_count =
        u32::try_from(messages.len()).map_err(|_| too_large(authed, session_id, "count"))?;
    let sealed_content_unavailable = !title.available
        || messages
            .iter()
            .any(|message| message.sealed_content_unavailable);
    let title = download_title(&title.text);
    let content = render_markdown(&title, exported_at, &messages);
    if content.len() > MAX_DOWNLOAD_BYTES {
        return Err(too_large(authed, session_id, "rendered"));
    }
    let format = SessionDownloadFormat::Markdown;
    Ok(SessionDownload {
        session_id,
        content,
        title,
        format,
        media_type: format.media_type().to_string(),
        exported_at,
        message_count,
        sealed_content_unavailable,
    })
}

pub async fn download_for(
    db: &Db,
    kek: &Arc<RootKek>,
    admin: &dyn AdminClient,
    authed: &AuthedUser,
    authorization: &str,
    session_id: Uuid,
) -> Result<SessionDownload> {
    refuse_bot(authed)?;
    ensure_download_allowed(admin, authorization).await?;
    let download = build_download(db, kek, authed, session_id, crate::clock::now()).await?;
    admin
        .post_session_download_audit(SessionDownloadAuditEvent::new(
            authed.user(),
            session_id,
            u64::from(download.message_count),
        ))
        .await?;
    info!(
        event = "chat_download",
        owner = %authed.user(),
        session = %session_id,
        messages = download.message_count,
        "chat downloaded"
    );
    Ok(download)
}

pub async fn answer_download(
    authed: AuthedUser,
    db: Db,
    kek: Arc<RootKek>,
    admin: Arc<dyn AdminClient>,
    headers: HeaderMap,
    session_id: Uuid,
) -> Result<Json<Data<SessionDownload>>> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or(GatewayError::Unauthenticated)?;
    Ok(crate::routes::house_reply::data(
        download_for(
            &db,
            &kek,
            admin.as_ref(),
            &authed,
            authorization,
            session_id,
        )
        .await?,
    ))
}

pub async fn download(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    headers: HeaderMap,
    Path(session_id): Path<Uuid>,
) -> Result<Json<Data<SessionDownload>>> {
    limit_downloads(&rate_limiter, &authed).await?;
    answer_download(authed, db, kek, admin, headers, session_id).await
}

#[cfg(test)]
#[path = "session_download_tests.rs"]
mod tests;
