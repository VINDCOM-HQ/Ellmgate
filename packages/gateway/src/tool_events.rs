use std::sync::Arc;

use uuid::Uuid;

use crate::auth::AuthedUser;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::{GatewayError, Result};

#[derive(Clone, Debug)]
pub struct ToolTurnRecord {
    pub tool_name: String,
    pub tool_call_id: String,
    pub subagent_type: Option<String>,
    pub description: Option<String>,
    pub prompt: Option<String>,
    pub arguments: String,
    pub content: String,
    pub status: String,
    pub is_mcp: bool,
    pub mcp_transport_failure: Option<crate::mcp::McpToolError>,
    pub approval_required: bool,
    pub policy_block: Option<crate::tool_policy::ToolPolicyRefusal>,
}

pub struct PersistToolEventInput<'a> {
    pub session_id: Uuid,
    pub user_message_id: Uuid,
    pub tool_call_id: &'a str,
    pub tool_name: &'a str,
    pub subagent_type: Option<&'a str>,
    pub description: Option<&'a str>,
    pub prompt: Option<&'a str>,
    pub content: &'a str,
    pub status: &'a str,
}

pub async fn persist_tool_event(
    db: &Db,
    authed: &AuthedUser,
    kek: &Arc<RootKek>,
    input: PersistToolEventInput<'_>,
) -> Result<Uuid> {
    let content_sealed = crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::TOOL_EVENT,
        input.content.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let description_sealed = match input.description.filter(|s| !s.is_empty()) {
        Some(text) => {
            let sealed = crypto::seal(
                kek,
                authed.tenant(),
                authed.user(),
                crypto::aad::TOOL_EVENT,
                text.as_bytes(),
            )
            .map_err(GatewayError::Internal)?;
            Some((sealed.ciphertext, sealed.nonce.to_vec()))
        }
        None => None,
    };

    let prompt_sealed = match input.prompt.filter(|s| !s.is_empty()) {
        Some(text) => {
            let sealed = crypto::seal(
                kek,
                authed.tenant(),
                authed.user(),
                crypto::aad::TOOL_EVENT,
                text.as_bytes(),
            )
            .map_err(GatewayError::Internal)?;
            Some((sealed.ciphertext, sealed.nonce.to_vec()))
        }
        None => None,
    };

    let mut scoped = db.scope(authed).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_message_tool_events (
             session_id, user_message_id, tenant_id, user_id,
             tool_call_id, tool_name, subagent_type,
             description_ct, description_nonce,
             prompt_ct, prompt_nonce,
             content_ct, content_nonce, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id",
    )
    .bind(input.session_id)
    .bind(input.user_message_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(input.tool_call_id)
    .bind(input.tool_name)
    .bind(input.subagent_type)
    .bind(description_sealed.as_ref().map(|(ct, _)| ct.as_slice()))
    .bind(
        description_sealed
            .as_ref()
            .map(|(_, nonce)| nonce.as_slice()),
    )
    .bind(prompt_sealed.as_ref().map(|(ct, _)| ct.as_slice()))
    .bind(prompt_sealed.as_ref().map(|(_, nonce)| nonce.as_slice()))
    .bind(&content_sealed.ciphertext)
    .bind(content_sealed.nonce.to_vec())
    .bind(input.status)
    .fetch_one(scoped.tx().as_mut())
    .await?;

    scoped.commit().await?;
    Ok(id)
}
