use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use ellmgate_gateway_api::sessions::SummarizeResult;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::admin::{AdminClient, CompactionModelRef, ContextPolicyManaged, ModelInfo};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::content_dlp::ContentScanner;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::providers::{ChatMessage, MessageRole, ProviderRegistry};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::sealed_read;

#[path = "session_compaction_summary.rs"]
pub mod summary;

pub use summary::{SummaryOutcome, resolve_configured_model};

#[path = "session_compaction_in_flight.rs"]
mod in_flight;

pub use in_flight::CompactionInFlight;

pub const COMPACTION_SUMMARY_PREFIX: &str = "## Compaction Summary";
pub const COMPACTED_NOTICE: &str = "Earlier messages were summarised to make room.";

pub(crate) const COMPACTION_PROMPT: &str = "Summarise this conversation for context compaction. Output ONLY the structured markdown below — no preamble, no closing remarks, no acknowledgement of the task.\n\nIf the conversation above already contains an assistant message starting with `## Compaction Summary` (a previous compaction), TREAT THAT SUMMARY AS GROUND TRUTH. For the append-only sections (Session goal, Decisions and constraints, Files touched, Key references) you MUST reproduce the previous summary's content verbatim, then append any new entries from the messages since. Do NOT paraphrase, condense, or reorder prior content. Only `Most recent state` is replaced fresh each round.\n\nUse exactly this structure:\n\n## Compaction Summary\n\n### Session goal\n[The user's overall objective. Copy verbatim from prior summary if present; otherwise infer from the earliest user messages.]\n\n### Decisions and constraints\n[Append-only bulleted list. Durable choices, conventions, constraints, hard requirements. Copy prior list verbatim, then append new entries below.]\n\n### Files touched\n[Append-only bulleted list of files read/modified, with one-line notes on what they're for. Copy prior list verbatim, then append new entries.]\n\n### Key references\n[Append-only list of URLs, tickets, RFCs, commit SHAs, or other external pointers mentioned. Copy prior list verbatim, append new.]\n\n### Most recent state\n[REPLACE this section fresh each round. What was just being worked on, what's still pending, and the next concrete step. 5-10 lines max.]\n\nIf a section has no content, write `- (none)` rather than omitting it.";

const DEFAULT_CONTEXT_LIMIT: u32 = ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS;
const DEFAULT_OUTPUT_LIMIT: u32 = 8_192;
pub const DEFAULT_COMPACTION_THRESHOLD: f64 = 0.85;
pub const MIN_MESSAGES_TO_KEEP: usize = 4;
const AUTO_COMPACTION_COOLDOWN_MS: i64 = 120_000;
pub const COMPACTION_USER_TEXT: &str = "[Context compacted: earlier messages were summarised.]";

static LAST_AUTO_COMPACT: LazyLock<Mutex<HashMap<Uuid, i64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone)]
pub struct PathMessage {
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub role: MessageRole,
    pub content: String,
    pub tokens_prompt: i32,
}

pub fn usable_context_tokens(context_limit: u32, output_limit: u32) -> u32 {
    context_limit.saturating_sub(output_limit)
}

pub fn should_compact(
    prompt_tokens: u32,
    context_limit: u32,
    output_limit: u32,
    threshold: f64,
) -> bool {
    if context_limit == 0 {
        return false;
    }
    let usable = usable_context_tokens(context_limit, output_limit);
    if usable == 0 {
        return false;
    }
    f64::from(prompt_tokens) > f64::from(usable) * threshold
}

pub fn auto_compaction_due(
    path: &[PathMessage],
    context_limit: u32,
    output_limit: u32,
    threshold: f64,
) -> bool {
    path.len() > MIN_MESSAGES_TO_KEEP
        && should_compact(
            last_assistant_prompt_tokens(path),
            context_limit,
            output_limit,
            threshold,
        )
}

pub fn splice_compacted_history(
    messages: Vec<ChatMessage>,
    summary_body: &str,
    kept: usize,
) -> Vec<ChatMessage> {
    let prefix_len = messages
        .iter()
        .take_while(|message| message.role == MessageRole::System)
        .count();
    let mut prefix = messages;
    let conversation: Vec<ChatMessage> = prefix
        .split_off(prefix_len)
        .into_iter()
        .filter(|message| message.role != MessageRole::System)
        .collect();
    let mut start = conversation.len().saturating_sub(kept);
    while start > 0
        && conversation
            .get(start)
            .is_some_and(|message| message.role == MessageRole::Tool)
    {
        start -= 1;
    }
    prefix
        .into_iter()
        .chain([
            ChatMessage::text(MessageRole::User, COMPACTION_USER_TEXT.to_string()),
            ChatMessage::text(MessageRole::Assistant, summary_body.to_string()),
        ])
        .chain(conversation.into_iter().skip(start))
        .collect()
}

pub fn compaction_threshold(policy: &ContextPolicyManaged) -> f64 {
    policy
        .threshold_ratio()
        .unwrap_or(DEFAULT_COMPACTION_THRESHOLD)
}

pub fn can_auto_compact_session(session_id: Uuid) -> bool {
    let map = LAST_AUTO_COMPACT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(last) = map.get(&session_id) else {
        return true;
    };
    chrono::Utc::now().timestamp_millis() - last >= AUTO_COMPACTION_COOLDOWN_MS
}

pub fn claim_auto_compaction(session_id: Uuid) -> bool {
    let mut map = LAST_AUTO_COMPACT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let now = chrono::Utc::now().timestamp_millis();
    if map
        .get(&session_id)
        .is_some_and(|last| now - last < AUTO_COMPACTION_COOLDOWN_MS)
    {
        return false;
    }
    map.retain(|_, last| now - *last < AUTO_COMPACTION_COOLDOWN_MS);
    map.insert(session_id, now);
    true
}

fn is_summary_content(content: &str) -> bool {
    content.trim_start().starts_with(COMPACTION_SUMMARY_PREFIX)
}

fn is_prior_compaction(message: &PathMessage) -> bool {
    match message.role {
        MessageRole::User => message.content == COMPACTION_USER_TEXT,
        MessageRole::Assistant => is_summary_content(&message.content),
        _ => false,
    }
}

pub fn holds_only_prior_compaction(messages: &[PathMessage]) -> bool {
    !messages.is_empty() && messages.iter().all(is_prior_compaction)
}

pub fn last_assistant_prompt_tokens(path: &[PathMessage]) -> u32 {
    for msg in path.iter().rev() {
        if msg.role != MessageRole::Assistant {
            continue;
        }
        if is_summary_content(&msg.content) {
            continue;
        }
        if msg.tokens_prompt > 0 {
            return msg.tokens_prompt as u32;
        }
    }
    0
}

pub fn model_limits(
    catalogue: Option<&[crate::admin::ConsoleChatProvider]>,
    model: &ModelInfo,
) -> (u32, u32) {
    let Some(meta) = catalogue
        .and_then(|data| data.iter().find(|bucket| bucket.id == model.provider_id))
        .and_then(|bucket| bucket.models.get(&model.model_id))
    else {
        return (DEFAULT_CONTEXT_LIMIT, DEFAULT_OUTPUT_LIMIT);
    };
    let bounded = |value: u64| u32::try_from(value).unwrap_or(u32::MAX).max(1);
    (bounded(meta.limit.context), bounded(meta.limit.output))
}

async fn load_active_path_messages(
    scoped: &mut crate::db::ScopedDb<'_>,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    leaf_id: Uuid,
) -> Result<Vec<PathMessage>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        id: Uuid,
        parent_id: Option<Uuid>,
        role: String,
        content_ct: Vec<u8>,
        content_nonce: Vec<u8>,
        tokens_prompt: i32,
    }

    let rows: Vec<Row> = sqlx::query_as(
        "WITH RECURSIVE path AS (
             SELECT id, parent_id, role, content_ct, content_nonce, tokens_prompt, 0 AS up
             FROM chat_messages WHERE id = $1
             UNION ALL
             SELECT m.id, m.parent_id, m.role, m.content_ct, m.content_nonce, m.tokens_prompt, p.up + 1
             FROM chat_messages m
             JOIN path p ON m.id = p.parent_id
         )
         SELECT id, parent_id, role, content_ct, content_nonce, tokens_prompt FROM path ORDER BY up DESC",
    )
    .bind(leaf_id)
    .fetch_all(scoped.tx().as_mut())
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let content = sealed_read::open_message_content(
            kek,
            authed.tenant(),
            authed.user(),
            row.id,
            row.content_ct,
            &row.content_nonce,
        );
        if !content.available {
            return Err(GatewayError::BadRequest(crate::error::BadRequestInfo::new(
                "session content unavailable",
            )));
        }
        let role = match row.role.as_str() {
            "user" => MessageRole::User,
            "assistant" => MessageRole::Assistant,
            "system" => MessageRole::System,
            _ => {
                return Err(GatewayError::Internal(anyhow::anyhow!(
                    "stored role corrupted"
                )));
            }
        };
        out.push(PathMessage {
            id: row.id,
            parent_id: row.parent_id,
            role,
            content: content.text,
            tokens_prompt: row.tokens_prompt,
        });
    }
    Ok(out)
}

async fn session_active_leaf(
    scoped: &mut crate::db::ScopedDb<'_>,
    session_id: Uuid,
) -> Result<Option<Uuid>> {
    let leaf: Option<(Option<Uuid>,)> =
        sqlx::query_as("SELECT active_leaf_id FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    Ok(leaf.and_then(|(id,)| id))
}

fn conversation_from_path(messages: &[PathMessage]) -> Vec<ChatMessage> {
    messages
        .iter()
        .filter(|m| matches!(m.role, MessageRole::User | MessageRole::Assistant))
        .filter(|m| !m.content.trim().is_empty())
        .map(|m| ChatMessage::text(m.role, m.content.clone()))
        .collect()
}

struct CompactionModels<'a> {
    conversation: &'a ModelInfo,
    summary: &'a ModelInfo,
}

struct CompactionSplice {
    parent_for_user: Option<Uuid>,
    first_kept_id: Uuid,
}

struct CompactionSummary<'a> {
    text: &'a str,
    prompt_tokens: i32,
    completion_tokens: i32,
}

async fn persist_compaction_messages(
    scoped: &mut crate::db::ScopedDb<'_>,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    session_id: Uuid,
    models: CompactionModels<'_>,
    splice: CompactionSplice,
    summary: CompactionSummary<'_>,
) -> Result<()> {
    let CompactionSplice {
        parent_for_user,
        first_kept_id,
    } = splice;
    let CompactionSummary {
        text: summary_text,
        prompt_tokens: summary_prompt_tokens,
        completion_tokens: summary_completion_tokens,
    } = summary;
    let user_sealed = crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::MESSAGE_CONTENT,
        COMPACTION_USER_TEXT.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (
             session_id, tenant_id, user_id, role, parent_id,
             content_ct, content_nonce, model_id, provider_id,
             tokens_prompt, tokens_completion
         ) VALUES ($1, $2, $3, 'user', $4, $5, $6, $7, $8, 0, 0)
         RETURNING id",
    )
    .bind(session_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(parent_for_user)
    .bind(&user_sealed.ciphertext)
    .bind(user_sealed.nonce.to_vec())
    .bind(&models.conversation.model_id)
    .bind(&models.conversation.provider_id)
    .fetch_one(scoped.tx().as_mut())
    .await?;

    let summary_sealed = crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::MESSAGE_CONTENT,
        summary_text.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let summary_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (
             session_id, tenant_id, user_id, role, parent_id,
             content_ct, content_nonce, model_id, provider_id,
             tokens_prompt, tokens_completion
         ) VALUES ($1, $2, $3, 'assistant', $4, $5, $6, $7, $8, $9, $10)
         RETURNING id",
    )
    .bind(session_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(user_id)
    .bind(&summary_sealed.ciphertext)
    .bind(summary_sealed.nonce.to_vec())
    .bind(&models.summary.model_id)
    .bind(&models.summary.provider_id)
    .bind(summary_prompt_tokens)
    .bind(summary_completion_tokens)
    .fetch_one(scoped.tx().as_mut())
    .await?;

    sqlx::query("UPDATE chat_messages SET parent_id = $1 WHERE id = $2")
        .bind(summary_id)
        .bind(first_kept_id)
        .execute(scoped.tx().as_mut())
        .await?;

    Ok(())
}

pub struct CompactSessionInput<'a> {
    pub db: &'a Db,
    pub kek: &'a Arc<RootKek>,
    pub authed: &'a AuthContext,
    pub admin: &'a dyn AdminClient,
    pub providers: &'a ProviderRegistry,
    pub session_id: Uuid,
    pub model: &'a ModelInfo,
    pub compaction_model: Option<&'a CompactionModelRef>,
    pub content_scanner: Option<&'a dyn ContentScanner>,
    pub auto: bool,
    pub threshold: f64,
    pub(crate) request_log_surface: RequestLogSurface,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompactionRun {
    NotRun,
    Compacted {
        summary_body: String,
        kept: usize,
        prompt_tokens_after: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutoCompactOutcome {
    NotRun,
    Compacted { summary_body: String, kept: usize },
    Failed,
}

pub async fn compact_session(input: CompactSessionInput<'_>) -> Result<SummarizeResult> {
    Ok(match run_session_compaction(input).await? {
        CompactionRun::NotRun => SummarizeResult {
            compacted: false,
            prompt_tokens_after: None,
        },
        CompactionRun::Compacted {
            prompt_tokens_after,
            ..
        } => SummarizeResult {
            compacted: true,
            prompt_tokens_after: Some(prompt_tokens_after),
        },
    })
}

fn replay_scan_context(session_id: Uuid) -> gateway_core::content_dlp::DlpScanContext {
    gateway_core::content_dlp::DlpScanContext::surface(
        gateway_core::content_dlp::DLP_SURFACE_CHAT_REPLAY,
    )
    .with_session(session_id)
}

fn reply_scan_context(session_id: Uuid) -> gateway_core::content_dlp::DlpScanContext {
    gateway_core::content_dlp::DlpScanContext::surface(
        gateway_core::content_dlp::DLP_SURFACE_ASSISTANT_REPLY,
    )
    .with_session(session_id)
}

async fn scan_summary(
    scanner: Option<&dyn ContentScanner>,
    authed: &AuthContext,
    session_id: Uuid,
    reply_masker: Option<&std::sync::Arc<dyn crate::content_dlp::ReplyMasker>>,
    text: &str,
) -> Result<String> {
    let masked = crate::content_dlp::mask_reply(reply_masker, text);
    match scanner {
        Some(scanner) if !masked.is_empty() => Ok(scanner
            .process(authed, &reply_scan_context(session_id), &masked)
            .await?
            .text),
        _ => Ok(masked),
    }
}

fn with_summary_prefix(text: String) -> String {
    if text.trim_start().starts_with(COMPACTION_SUMMARY_PREFIX) {
        text
    } else {
        format!("{COMPACTION_SUMMARY_PREFIX}\n\n{}", text.trim())
    }
}

async fn path_unchanged(
    scoped: &mut crate::db::ScopedDb<'_>,
    session_id: Uuid,
    leaf: Uuid,
    first_kept: Uuid,
    last_compacted: Uuid,
) -> Result<bool> {
    let locked: Option<(Option<Uuid>,)> =
        sqlx::query_as("SELECT active_leaf_id FROM chat_sessions WHERE id = $1 FOR UPDATE")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    if locked.and_then(|(id,)| id) != Some(leaf) {
        return Ok(false);
    }
    let parent: Option<(Option<Uuid>,)> =
        sqlx::query_as("SELECT parent_id FROM chat_messages WHERE id = $1 FOR UPDATE")
            .bind(first_kept)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    Ok(parent.and_then(|(id,)| id) == Some(last_compacted))
}

pub async fn run_session_compaction(input: CompactSessionInput<'_>) -> Result<CompactionRun> {
    let mut scoped = input.db.scope(input.authed).await?;
    let leaf = session_active_leaf(&mut scoped, input.session_id)
        .await?
        .ok_or(GatewayError::NotFound)?;
    let Some(_in_flight) = CompactionInFlight::claim(input.session_id) else {
        debug!(session_id = %input.session_id, "compaction already in flight; skipping");
        scoped.commit().await?;
        return Ok(CompactionRun::NotRun);
    };
    let path = load_active_path_messages(&mut scoped, input.kek, input.authed, leaf).await?;
    scoped.commit().await?;
    let catalogue = input.admin.chat_providers(input.authed).await.ok();
    let (context_limit, output_limit) = model_limits(catalogue.as_deref(), input.model);

    if path.len() <= MIN_MESSAGES_TO_KEEP {
        return Ok(CompactionRun::NotRun);
    }

    let keep_start = path.len().saturating_sub(MIN_MESSAGES_TO_KEEP);
    let to_compact = &path[..keep_start];
    let to_keep = &path[keep_start..];
    if holds_only_prior_compaction(to_compact) {
        return Ok(CompactionRun::NotRun);
    }

    if input.auto {
        if !auto_compaction_due(&path, context_limit, output_limit, input.threshold) {
            return Ok(CompactionRun::NotRun);
        }
        if !claim_auto_compaction(input.session_id) {
            return Ok(CompactionRun::NotRun);
        }
    }

    let (Some(first_compacted), Some(last_compacted), Some(first_kept)) =
        (to_compact.first(), to_compact.last(), to_keep.first())
    else {
        return Ok(CompactionRun::NotRun);
    };

    let mut conversation = conversation_from_path(to_compact);
    if conversation.is_empty() {
        return Ok(CompactionRun::NotRun);
    }

    let reply_masker = match input.content_scanner {
        Some(scanner) => {
            crate::content_dlp::scan_outbound_history(
                scanner,
                input.authed,
                &replay_scan_context(input.session_id),
                &mut conversation,
            )
            .await?
            .reply_masker
        }
        None => None,
    };

    crate::routes::chat::quota_gate::enforce_quota(
        input.admin,
        input.authed,
        &input.model.model_id,
    )
    .await?;

    let content_tokens =
        summary::estimate_tokens(&conversation).max(last_assistant_prompt_tokens(to_compact));
    let Some(summary) = summary::summarise(summary::SummaryRequest {
        admin: input.admin,
        providers: input.providers,
        authed: input.authed,
        session_id: input.session_id,
        conversation_model: input.model,
        compaction_model: input.compaction_model,
        catalogue: catalogue.as_deref(),
        conversation: &conversation,
        content_tokens,
        request_log_surface: input.request_log_surface,
    })
    .await?
    else {
        return Ok(CompactionRun::NotRun);
    };

    let scanned = scan_summary(
        input.content_scanner,
        input.authed,
        input.session_id,
        reply_masker.as_ref(),
        &summary.text,
    )
    .await?;
    if scanned.trim().is_empty() {
        return Ok(CompactionRun::NotRun);
    }
    let summary_body = with_summary_prefix(scanned);

    let remove_ids: Vec<Uuid> = to_compact.iter().map(|m| m.id).collect();
    let first_kept = first_kept.id;
    let parent_for_user = first_compacted.parent_id;

    let mut scoped = input.db.scope(input.authed).await?;
    if !path_unchanged(
        &mut scoped,
        input.session_id,
        leaf,
        first_kept,
        last_compacted.id,
    )
    .await?
    {
        debug!(session_id = %input.session_id, "session changed during compaction; skipping");
        return Ok(CompactionRun::NotRun);
    }

    persist_compaction_messages(
        &mut scoped,
        input.kek,
        input.authed,
        input.session_id,
        CompactionModels {
            conversation: input.model,
            summary: &summary.model,
        },
        CompactionSplice {
            parent_for_user,
            first_kept_id: first_kept,
        },
        CompactionSummary {
            text: &summary_body,
            prompt_tokens: i32::try_from(summary.prompt_tokens).unwrap_or(i32::MAX),
            completion_tokens: i32::try_from(summary.completion_tokens).unwrap_or(i32::MAX),
        },
    )
    .await?;

    sqlx::query("DELETE FROM chat_message_attachments WHERE message_id = ANY($1)")
        .bind(&remove_ids)
        .execute(scoped.tx().as_mut())
        .await?;

    sqlx::query("DELETE FROM chat_messages WHERE id = ANY($1)")
        .bind(&remove_ids)
        .execute(scoped.tx().as_mut())
        .await?;

    sqlx::query("UPDATE chat_sessions SET updated_at = now() WHERE id = $1")
        .bind(input.session_id)
        .execute(scoped.tx().as_mut())
        .await?;

    scoped.commit().await?;

    let prompt_after = summary::estimate_text_tokens(
        [COMPACTION_USER_TEXT, summary_body.as_str()]
            .into_iter()
            .chain(to_keep.iter().map(|message| message.content.as_str())),
    );
    Ok(CompactionRun::Compacted {
        summary_body,
        kept: to_keep.len(),
        prompt_tokens_after: prompt_after,
    })
}

pub struct AutoCompactInput<'a> {
    pub db: &'a Db,
    pub kek: &'a Arc<RootKek>,
    pub authed: &'a AuthContext,
    pub admin: &'a dyn AdminClient,
    pub providers: &'a ProviderRegistry,
    pub session_id: Uuid,
    pub model: &'a ModelInfo,
    pub policy: &'a ContextPolicyManaged,
    pub content_scanner: Option<&'a dyn ContentScanner>,
    pub(crate) request_log_surface: RequestLogSurface,
}

pub async fn maybe_auto_compact(input: AutoCompactInput<'_>) -> AutoCompactOutcome {
    if !input.policy.auto_compaction {
        return AutoCompactOutcome::NotRun;
    }
    let result = run_session_compaction(CompactSessionInput {
        db: input.db,
        kek: input.kek,
        authed: input.authed,
        admin: input.admin,
        providers: input.providers,
        session_id: input.session_id,
        model: input.model,
        compaction_model: input.policy.compaction_model.as_ref(),
        content_scanner: input.content_scanner,
        auto: true,
        threshold: compaction_threshold(input.policy),
        request_log_surface: input.request_log_surface,
    })
    .await;

    match result {
        Ok(CompactionRun::NotRun) => AutoCompactOutcome::NotRun,
        Ok(CompactionRun::Compacted {
            summary_body, kept, ..
        }) => AutoCompactOutcome::Compacted { summary_body, kept },
        Err(e) => {
            warn!(session_id = %input.session_id, error = %e, "auto-compaction failed");
            AutoCompactOutcome::Failed
        }
    }
}

pub async fn compact_for_turn(
    input: AutoCompactInput<'_>,
    client_owns_compaction: bool,
    history: Vec<ChatMessage>,
) -> (Vec<ChatMessage>, bool) {
    if client_owns_compaction {
        return (history, false);
    }
    match maybe_auto_compact(input).await {
        AutoCompactOutcome::Compacted { summary_body, kept } => {
            (splice_compacted_history(history, &summary_body, kept), true)
        }
        AutoCompactOutcome::NotRun | AutoCompactOutcome::Failed => (history, false),
    }
}

#[cfg(test)]
#[path = "session_compaction_tests.rs"]
mod tests;
