use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::ChatCompletionBody;
use super::persist::{current_active_leaf, load_active_path_with_ids};
use super::turn_history::{HistoryOwner, LoadedHistory, turn_messages};
use crate::auth::AuthedUser;
use crate::crypto::{self, RootKek, Sealed};
use crate::db::{Db, ScopedDb};
use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::providers::{ChatMessage, MessageRole, ReasoningEffort};

const PARAMETERS_UNAVAILABLE: &str = "the original turn parameters are not stored";
const CONTENT_UNAVAILABLE: &str = "session content unavailable";

type SealedParameterColumns = (Option<Vec<u8>>, Option<Vec<u8>>);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StoredTurnParameters {
    pub(crate) model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) temperature: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) top_p: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) max_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) reasoning_effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) persona_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) persona_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) skill_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) mcp_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) declarative_plugin_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) system_override: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) tool_preferences: BTreeMap<String, bool>,
}

impl StoredTurnParameters {
    pub(crate) fn from_body(body: &ChatCompletionBody) -> Self {
        Self {
            model: body.model.clone(),
            provider_id: body.provider_id.clone(),
            temperature: body.temperature,
            top_p: body.top_p,
            max_tokens: body.max_tokens,
            reasoning_effort: body.reasoning_effort,
            persona_id: body.persona_id,
            persona_name: body.persona_name.clone(),
            skill_names: body.skill_names.clone(),
            mcp_names: body.mcp_names.clone(),
            declarative_plugin_names: body.declarative_plugin_names.clone(),
            system_override: body.system_override.clone(),
            tool_preferences: body
                .tool_preferences
                .iter()
                .map(|(name, enabled)| (name.clone(), *enabled))
                .collect(),
        }
    }

    pub(crate) fn replay_body(
        self,
        session_id: Uuid,
        model_override: Option<String>,
    ) -> ChatCompletionBody {
        let (model, provider_id) = match model_override {
            Some(model) => (model, None),
            None => (self.model, self.provider_id),
        };
        ChatCompletionBody {
            session_id,
            model,
            provider_id,
            messages: Vec::new(),
            temperature: self.temperature,
            max_tokens: self.max_tokens,
            persona_id: self.persona_id,
            persona_name: self.persona_name,
            skill_names: self.skill_names,
            mcp_names: self.mcp_names,
            declarative_plugin_names: self.declarative_plugin_names,
            system_override: self.system_override,
            attachments: Vec::new(),
            tools: None,
            tool_choice: None,
            top_p: self.top_p,
            store: None,
            reasoning_effort: self.reasoning_effort,
            thinking_budget: None,
            response_format: None,
            stop: None,
            presence_penalty: None,
            frequency_penalty: None,
            seed: None,
            wire_user: None,
            tool_preferences: self.tool_preferences.into_iter().collect(),
            pending_remote_image_urls: Vec::new(),
            client_compaction: false,
            client_omitted_attachments: 0,
        }
    }

    pub(crate) fn seal(&self, kek: &RootKek, authed: &AuthedUser) -> Result<Sealed> {
        seal_metadata(self, kek, authed)
    }

    pub(crate) fn open_for_owner(
        kek: &RootKek,
        tenant: crate::ids::TenantId,
        user: crate::ids::UserId,
        ciphertext: &[u8],
        nonce: &[u8],
    ) -> Result<Self> {
        open_metadata(kek, tenant, user, ciphertext, nonce)
    }
}

pub(crate) enum MessageTurnMetadata<'a> {
    Replay(&'a StoredTurnParameters),
    ReplyPersona(&'a str),
}

impl MessageTurnMetadata<'_> {
    pub(crate) fn seal(&self, kek: &RootKek, authed: &AuthedUser) -> Result<Sealed> {
        match self {
            Self::Replay(parameters) => parameters.seal(kek, authed),
            Self::ReplyPersona(name) => {
                seal_metadata(&serde_json::json!({ "personaName": name }), kek, authed)
            }
        }
    }
}

fn seal_metadata(value: &impl Serialize, kek: &RootKek, authed: &AuthedUser) -> Result<Sealed> {
    let plaintext = serde_json::to_vec(value).map_err(|error| {
        GatewayError::Internal(anyhow::anyhow!("turn metadata encode: {error}"))
    })?;
    crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::TURN_PARAMETERS,
        &plaintext,
    )
    .map_err(GatewayError::Internal)
}

fn open_metadata<T: serde::de::DeserializeOwned>(
    kek: &RootKek,
    tenant: crate::ids::TenantId,
    user: crate::ids::UserId,
    ciphertext: &[u8],
    nonce: &[u8],
) -> Result<T> {
    let unavailable = || GatewayError::BadRequest(BadRequestInfo::new(CONTENT_UNAVAILABLE));
    let sealed = Sealed {
        ciphertext: ciphertext.to_vec(),
        nonce: nonce.try_into().map_err(|_| unavailable())?,
    };
    let plaintext = crypto::open(kek, tenant, user, crypto::aad::TURN_PARAMETERS, &sealed)
        .map_err(|_| unavailable())?;
    serde_json::from_slice(&plaintext).map_err(|_| unavailable())
}

pub(crate) fn stored_persona_name(
    kek: &RootKek,
    tenant: crate::ids::TenantId,
    user: crate::ids::UserId,
    ciphertext: &[u8],
    nonce: &[u8],
) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PersonaFields {
        persona_id: Option<Uuid>,
        persona_name: Option<String>,
    }
    let fields: PersonaFields = open_metadata(kek, tenant, user, ciphertext, nonce).ok()?;
    if fields.persona_id.is_some() {
        return None;
    }
    fields
        .persona_name
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TurnOrigin {
    Fresh,
    Retry {
        user_message_id: Uuid,
    },
    Edit {
        parent_id: Option<Uuid>,
        content: String,
    },
}

impl TurnOrigin {
    pub(crate) const fn is_fresh(&self) -> bool {
        matches!(self, Self::Fresh)
    }

    pub(crate) const fn replayed_user_message(&self) -> Option<Uuid> {
        match self {
            Self::Retry { user_message_id } => Some(*user_message_id),
            Self::Fresh | Self::Edit { .. } => None,
        }
    }

    pub(crate) const fn prompt_surface(&self) -> &'static str {
        match self {
            Self::Fresh => gateway_core::content_dlp::DLP_SURFACE_CHAT_PROMPT,
            Self::Retry { .. } | Self::Edit { .. } => {
                gateway_core::content_dlp::DLP_SURFACE_CHAT_REPLAY
            }
        }
    }

    pub(crate) async fn new_message_parent(
        &self,
        db: &Db,
        authed: &AuthedUser,
        session_id: Uuid,
    ) -> Result<Option<Uuid>> {
        match self {
            Self::Edit { parent_id, .. } => Ok(*parent_id),
            Self::Fresh | Self::Retry { .. } => current_active_leaf(db, authed, session_id).await,
        }
    }

    pub(crate) async fn routing_text(
        &self,
        db: &Db,
        kek: &Arc<RootKek>,
        authed: &AuthedUser,
        body: &ChatCompletionBody,
    ) -> Result<String> {
        match self {
            Self::Fresh => Ok(super::persona_model::last_user_text(&body.messages)),
            Self::Edit { content, .. } => Ok(content.clone()),
            Self::Retry { user_message_id } => {
                Ok(stored_path(db, kek, authed, Some(*user_message_id))
                    .await?
                    .messages
                    .into_iter()
                    .rev()
                    .find(|message| message.role == MessageRole::User)
                    .map(|message| message.content)
                    .unwrap_or_default())
            }
        }
    }

    pub(crate) async fn history(
        &self,
        db: &Db,
        kek: &Arc<RootKek>,
        authed: &AuthedUser,
        owner: HistoryOwner,
        body: &ChatCompletionBody,
    ) -> Result<LoadedHistory> {
        match self {
            Self::Fresh => turn_messages(db, kek, authed, owner, body).await,
            Self::Retry { user_message_id } => {
                stored_path(db, kek, authed, Some(*user_message_id)).await
            }
            Self::Edit { parent_id, content } => {
                let prior = stored_path(db, kek, authed, *parent_id).await?;
                Ok(prior.followed_by(ChatMessage::text(MessageRole::User, content.clone())))
            }
        }
    }
}

async fn stored_path(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    leaf: Option<Uuid>,
) -> Result<LoadedHistory> {
    let Some(leaf) = leaf else {
        return Ok(LoadedHistory::from_client(Vec::new()));
    };
    let mut scoped = db.scope(authed).await?;
    let path = load_active_path_with_ids(&mut scoped, kek, authed, leaf).await?;
    scoped.commit().await?;
    Ok(LoadedHistory::from_stored(path))
}

pub(crate) async fn load_turn_parameters(
    scoped: &mut ScopedDb<'_>,
    kek: &RootKek,
    authed: &AuthedUser,
    message_id: Uuid,
) -> Result<StoredTurnParameters> {
    let row: Option<SealedParameterColumns> = sqlx::query_as(
        "SELECT turn_parameters_ct, turn_parameters_nonce FROM chat_messages WHERE id = $1",
    )
    .bind(message_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    match row {
        None => Err(GatewayError::NotFound),
        Some((Some(ciphertext), Some(nonce))) => StoredTurnParameters::open_for_owner(
            kek,
            authed.tenant(),
            authed.user(),
            &ciphertext,
            &nonce,
        ),
        Some(_) => Err(GatewayError::BadRequest(BadRequestInfo::new(
            PARAMETERS_UNAVAILABLE,
        ))),
    }
}

#[cfg(test)]
#[path = "turn_replay_tests.rs"]
mod tests;
