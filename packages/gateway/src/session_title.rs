use std::sync::Arc;

use futures::StreamExt;
use tracing::warn;
use uuid::Uuid;

use crate::admin::{AdminClient, ModelInfo};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::Result;
use crate::language_policy::TurnLanguagePolicy;
use crate::providers::{ChatEvent, ChatMessage, ChatRequest, MessageRole, ProviderRegistry};

const TITLE_PROMPT: &str = include_str!("../assets/prompts/title.txt");

const PARENT_PREFIX: &str = "New session - ";
const CHILD_PREFIX: &str = "Child session - ";

pub struct EnsureTitleCtx<'a> {
    pub db: &'a Db,
    pub kek: &'a Arc<RootKek>,
    pub admin: &'a Arc<dyn AdminClient>,
    pub providers: &'a Arc<ProviderRegistry>,
    pub authed: &'a AuthContext,
    pub session_id: Uuid,
    pub chat_model: &'a ModelInfo,
    pub title_model: Option<&'a ModelInfo>,
}

pub async fn ensure_after_first_turn(ctx: &EnsureTitleCtx<'_>, user_content: &str) {
    let trimmed = user_content.trim();
    if trimmed.is_empty() {
        return;
    }

    let current = match load_session_title(ctx).await {
        Ok(t) => t,
        Err(e) => {
            warn!(session_id = %ctx.session_id, error = %e, "session title: load failed");
            return;
        }
    };

    if !is_placeholder_title(&current) {
        return;
    }

    let language = crate::language_policy::for_turn(
        crate::language_policy::shared(),
        ctx.admin.as_ref(),
        ctx.authed.tenant(),
    )
    .await;
    let fallback = fallback_title_from_user_text(trimmed);
    let title = match generate_title_llm(ctx, trimmed, &language).await {
        Ok(Some(raw)) => {
            let cleaned = apply_title_cleanup(&language, &clean_llm_title(&raw));
            if cleaned.is_empty() || (looks_generic_sidebar_title(&cleaned) && !fallback.is_empty())
            {
                fallback.clone()
            } else {
                cleaned
            }
        }
        Ok(None) | Err(_) => fallback.clone(),
    };

    if title.is_empty() {
        return;
    }

    if let Err(e) = update_session_title(ctx, &title).await {
        warn!(session_id = %ctx.session_id, error = %e, "session title: update failed");
    }
}

pub fn is_placeholder_title(title: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    if t.eq_ignore_ascii_case("new chat") {
        return true;
    }
    if t.eq_ignore_ascii_case("new session") || t.eq_ignore_ascii_case("child session") {
        return true;
    }
    if is_timestamp_default_title(t, PARENT_PREFIX) || is_timestamp_default_title(t, CHILD_PREFIX) {
        return true;
    }
    false
}

fn is_timestamp_default_title(title: &str, prefix: &str) -> bool {
    if !title.starts_with(prefix) {
        return false;
    }
    let rest = title[prefix.len()..].trim();
    rest.len() >= 20
        && rest.contains('T')
        && rest.ends_with('Z')
        && rest
            .chars()
            .all(|c| c.is_ascii_digit() || c == 'T' || c == ':' || c == '.' || c == 'Z' || c == '-')
}

pub fn fallback_title_from_user_text(text: &str) -> String {
    let raw = text.trim();
    if raw.is_empty() {
        return String::new();
    }
    let line = raw.split('\n').next().unwrap_or(raw).trim();
    if line.is_empty() {
        return String::new();
    }
    if line.chars().count() > 50 {
        let truncated: String = line.chars().take(47).collect();
        format!("{truncated}...")
    } else {
        line.to_string()
    }
}

pub fn looks_generic_sidebar_title(title: &str) -> bool {
    let t = title.trim().to_lowercase();
    t.contains("greeting")
        && (t.contains("conversation") || t.contains("intro") || t.contains("message"))
        || t.contains("greeting and intro")
        || t.contains("intro message")
        || t.contains("new session")
        || t == "light chat"
        || t == "quick check-in"
}

pub fn clean_llm_title(raw: &str) -> String {
    let stripped = strip_xml_block(raw, "think");
    let stripped = strip_xml_block(&stripped, "redacted_thinking");

    let line = stripped
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");

    if line.is_empty() {
        return String::new();
    }

    if line.chars().count() > 100 {
        let truncated: String = line.chars().take(97).collect();
        format!("{truncated}...")
    } else {
        line.to_string()
    }
}

fn strip_xml_block(s: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = s.to_string();
    while let Some(start) = out.find(&open) {
        if let Some(end) = out[start..].find(&close) {
            let end_idx = start + end + close.len();
            out.replace_range(start..end_idx, "");
        } else {
            break;
        }
    }
    out
}

async fn load_session_title(ctx: &EnsureTitleCtx<'_>) -> Result<String> {
    let mut scoped = ctx.db.scope(ctx.authed).await?;
    let row: Option<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT title_ct, title_nonce FROM chat_sessions WHERE id = $1")
            .bind(ctx.session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    scoped.commit().await?;

    let Some((ct, nonce)) = row else {
        return Ok(String::new());
    };
    let title = crate::sealed_read::open_session_title(
        ctx.kek,
        ctx.authed.tenant(),
        ctx.authed.user(),
        ctx.session_id,
        ct,
        &nonce,
    );
    Ok(if title.available {
        title.text
    } else {
        String::new()
    })
}

async fn update_session_title(ctx: &EnsureTitleCtx<'_>, title: &str) -> Result<()> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Ok(());
    }

    let sealed = crypto::seal(
        ctx.kek,
        ctx.authed.tenant(),
        ctx.authed.user(),
        crypto::aad::SESSION_TITLE,
        title.as_bytes(),
    )
    .map_err(crate::error::GatewayError::Internal)?;

    let mut scoped = ctx.db.scope(ctx.authed).await?;
    sqlx::query(
        "UPDATE chat_sessions SET title_ct = $1, title_nonce = $2, updated_at = now() WHERE id = $3",
    )
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(ctx.session_id)
    .execute(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(())
}

pub fn title_messages(language: &TurnLanguagePolicy, user_content: &str) -> Vec<ChatMessage> {
    let instructions = std::iter::once(TITLE_PROMPT.to_string())
        .chain(language.prompt_block.clone())
        .map(|text| ChatMessage::text(MessageRole::System, text));
    let request = [
        "Generate a title for this conversation:\n".to_string(),
        user_content.to_string(),
    ]
    .into_iter()
    .map(|text| ChatMessage::text(MessageRole::User, text));
    instructions.chain(request).collect()
}

pub fn apply_title_cleanup(language: &TurnLanguagePolicy, title: &str) -> String {
    match &language.cleanup {
        Some(rules) => crate::language_policy::clean_text(rules, title)
            .trim()
            .to_string(),
        None => title.to_string(),
    }
}

async fn generate_title_llm(
    ctx: &EnsureTitleCtx<'_>,
    user_content: &str,
    language: &TurnLanguagePolicy,
) -> Result<Option<String>> {
    let model_info = ctx.title_model.unwrap_or(ctx.chat_model);
    if gateway_core::usage_meter::auxiliary_quota(
        ctx.admin.as_ref(),
        ctx.authed,
        &model_info.model_id,
        "session_title",
    )
    .await
        != gateway_core::usage_meter::AuxiliaryQuota::Allowed
    {
        return Ok(None);
    }
    let provider = ctx.providers.get(&model_info.provider_id).ok_or_else(|| {
        crate::error::GatewayError::Refused(gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED)
    })?;

    let cred = ctx
        .admin
        .fetch_model_credential(
            ctx.authed.tenant(),
            &model_info.provider_id,
            &model_info.model_id,
        )
        .await?;

    let req = ChatRequest {
        model: model_info.model_id.clone(),
        messages: title_messages(language, user_content),
        temperature: Some(0.5),
        max_tokens: Some(64),
        tools: None,
        tool_choice: None,
        top_p: None,
        store: None,
        reasoning_effort: None,
        reasoning_model: None,
        thinking_budget: None,
        response_format: None,
        stop: None,
        presence_penalty: None,
        frequency_penalty: None,
        seed: None,
    };

    let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
        ctx.admin.as_ref(),
        ctx.authed,
        model_info,
        Some(ctx.session_id),
        &req,
    )
    .await?;
    let started = std::time::Instant::now();
    let attempt = gateway_core::provisional_usage::bounded_auxiliary_call(
        ctx.admin.as_ref(),
        &reservation.provisional,
        async {
            match provider.chat_stream(&cred, req.clone()).await {
                Ok(stream) => Ok(collect_stream_text(stream).await),
                Err(error) => Err(error),
            }
        },
    )
    .await;
    let collected = match attempt {
        Some(Ok(collected)) => collected,
        Some(Err(error)) => {
            gateway_core::usage_meter::release_unopened_auxiliary_usage(
                ctx.admin.as_ref(),
                ctx.authed,
                &reservation,
                &error,
            )
            .await;
            return Err(crate::error::GatewayError::Internal(anyhow::anyhow!(
                "title provider: {error}"
            )));
        }
        None => CollectedTitle {
            text: String::new(),
            usage: gateway_core::usage_meter::MeteredUsage::default(),
            failed: true,
        },
    };
    let call = gateway_core::usage_meter::AuxiliaryCall {
        authed: ctx.authed,
        model: model_info,
        session_id: Some(ctx.session_id),
        request: &req,
        completion_chars: collected.text.chars().count(),
        failed: collected.failed,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    };
    gateway_core::usage_meter::record_reserved_auxiliary_usage(
        ctx.admin.as_ref(),
        &call,
        &collected.usage,
        &reservation,
    )
    .await?;
    if collected.failed {
        return Err(crate::error::GatewayError::Internal(anyhow::anyhow!(
            "title stream failed"
        )));
    }
    let text = collected.text;
    if text.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(text))
    }
}

pub(crate) struct CollectedTitle {
    pub text: String,
    pub usage: gateway_core::usage_meter::MeteredUsage,
    pub failed: bool,
}

pub(crate) async fn collect_stream_text(
    mut stream: std::pin::Pin<
        Box<
            dyn futures::Stream<
                    Item = std::result::Result<ChatEvent, crate::providers::ProviderError>,
                > + Send,
        >,
    >,
) -> CollectedTitle {
    let mut collected = CollectedTitle {
        text: String::new(),
        usage: gateway_core::usage_meter::MeteredUsage::default(),
        failed: false,
    };
    while let Some(result) = stream.next().await {
        match result {
            Err(error) => {
                warn!(error = %error, "session title: stream failed");
                collected.failed = true;
                break;
            }
            Ok(ChatEvent::Delta(chunk)) => collected.text.push_str(&chunk),
            Ok(event @ ChatEvent::Usage { .. }) => collected.usage.observe(&event),
            Ok(ChatEvent::Done { .. }) => break,
            Ok(
                ChatEvent::ToolCall { .. }
                | ChatEvent::ToolCallDelta { .. }
                | ChatEvent::Reasoning { .. }
                | ChatEvent::RateLimit { .. },
            ) => {}
        }
    }
    collected
}

pub async fn count_user_messages(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<i64> {
    let mut scoped = db.scope(authed).await?;
    let count: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM chat_messages WHERE session_id = $1 AND role = 'user'",
    )
    .bind(session_id)
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(count.0)
}

pub fn parse_title_model_env(raw: Option<String>) -> anyhow::Result<Option<ModelInfo>> {
    let Some(s) = raw.filter(|v| !v.trim().is_empty()) else {
        return Ok(None);
    };
    let (provider_id, model_id) = s
        .split_once(':')
        .ok_or_else(|| anyhow::anyhow!("GATEWAY_TITLE_MODEL must be provider_id:model_id"))?;
    let provider_id = provider_id.trim();
    let model_id = model_id.trim();
    if provider_id.is_empty() || model_id.is_empty() {
        return Err(anyhow::anyhow!(
            "GATEWAY_TITLE_MODEL must be provider_id:model_id"
        ));
    }
    Ok(Some(ModelInfo {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
    }))
}

#[cfg(test)]
#[path = "session_title_metering_tests.rs"]
mod metering_tests;

#[cfg(test)]
#[path = "session_title_language_tests.rs"]
mod language_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholder_detects_new_chat_and_session_defaults() {
        assert!(is_placeholder_title("New chat"));
        assert!(is_placeholder_title("new chat"));
        assert!(is_placeholder_title("New session"));
        assert!(is_placeholder_title(
            "New session - 2026-04-13T20:39:22.328Z"
        ));
        assert!(is_placeholder_title(
            "Child session - 2026-04-13T20:39:22.328Z"
        ));
        assert!(!is_placeholder_title("Debugging production 500 errors"));
        assert!(!is_placeholder_title("My bug report"));
    }

    #[test]
    fn fallback_uses_first_line_and_truncates() {
        assert_eq!(
            fallback_title_from_user_text("debug 500 errors\nsecond line"),
            "debug 500 errors"
        );
        let long = "a".repeat(60);
        let got = fallback_title_from_user_text(&long);
        assert!(got.ends_with("..."));
        assert!(got.chars().count() <= 50);
    }

    #[test]
    fn clean_llm_title_strips_thinking_and_caps_length() {
        assert_eq!(
            clean_llm_title("Debugging production 500 errors\n\n"),
            "Debugging production 500 errors"
        );
        let with_think = "<think>reasoning</think>\nRate limiting implementation";
        assert_eq!(clean_llm_title(with_think), "Rate limiting implementation");
    }

    #[test]
    fn generic_sidebar_titles_detected() {
        assert!(looks_generic_sidebar_title("Greeting conversation"));
        assert!(looks_generic_sidebar_title("New session"));
        assert!(!looks_generic_sidebar_title("Auth refresh token support"));
    }

    #[test]
    fn title_prompt_is_byte_identical_to_the_engine_title_prompt() {
        let engine_prompt = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../ellmgate-engine/crates/ellmgate-engine/assets/prompts/agent/title.txt");
        let engine_prompt = std::fs::read_to_string(engine_prompt).ok();
        assert_eq!(engine_prompt.as_deref(), Some(TITLE_PROMPT));
    }

    #[test]
    fn parse_title_model_env_values() {
        assert!(super::parse_title_model_env(None).unwrap().is_none());
        let m = super::parse_title_model_env(Some("openai:gpt-4o-mini".into()))
            .unwrap()
            .unwrap();
        assert_eq!(m.provider_id, "openai");
        assert_eq!(m.model_id, "gpt-4o-mini");
        assert!(super::parse_title_model_env(Some("bad".into())).is_err());
    }
}
