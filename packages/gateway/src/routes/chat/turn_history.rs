use std::sync::Arc;

use uuid::Uuid;

use super::persist::{StoredPath, current_active_leaf, load_active_path_with_ids};
use super::{ChatCompletionBody, ClientMessage, parse_role};
use crate::auth::AuthedUser;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::providers::{ChatMessage, MessageRole};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HistoryOwner {
    Client,
    Server,
}

impl HistoryOwner {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Server => "server",
        }
    }

    pub(crate) fn from_column(value: &str) -> Result<Self> {
        match value {
            "client" => Ok(Self::Client),
            "server" => Ok(Self::Server),
            _ => Err(GatewayError::Internal(anyhow::anyhow!(
                "stored history owner corrupted"
            ))),
        }
    }
}

pub(crate) struct LoadedHistory {
    pub(crate) messages: Vec<ChatMessage>,
    pub(crate) stored_ids: Vec<Option<Uuid>>,
}

impl LoadedHistory {
    pub(crate) fn from_client(messages: Vec<ChatMessage>) -> Self {
        Self {
            stored_ids: vec![None; messages.len()],
            messages,
        }
    }

    pub(crate) fn from_stored(path: StoredPath) -> Self {
        Self {
            stored_ids: path.ids.into_iter().map(Some).collect(),
            messages: path.messages,
        }
    }

    pub(crate) fn followed_by(self, next: ChatMessage) -> Self {
        Self {
            messages: self.messages.into_iter().chain([next]).collect(),
            stored_ids: self.stored_ids.into_iter().chain([None]).collect(),
        }
    }
}

const SINGLE_USER_MESSAGE: &str =
    "a turn on a server-held session carries exactly one user message";
const NO_CLIENT_TOOLS: &str = "client tools are not accepted on a server-held session";

fn refuse(detail: &str, param: &str) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param(detail, param))
}

fn is_plain_user_message(message: &ClientMessage) -> bool {
    message.role == MessageRole::User.as_str()
        && message.tool_calls.is_none()
        && message.tool_call_id.is_none()
        && message.reasoning_content.is_none()
}

pub(crate) fn server_turn_message(body: &ChatCompletionBody) -> Result<ChatMessage> {
    if body.tools.as_ref().is_some_and(|tools| !tools.is_empty()) {
        return Err(refuse(NO_CLIENT_TOOLS, "tools"));
    }
    if body.tool_choice.is_some() {
        return Err(refuse(NO_CLIENT_TOOLS, "tool_choice"));
    }
    match body.messages.as_slice() {
        [message] if is_plain_user_message(message) => Ok(ChatMessage::text(
            MessageRole::User,
            message.content.clone().unwrap_or_default(),
        )),
        _ => Err(refuse(SINGLE_USER_MESSAGE, "messages")),
    }
}

pub(crate) fn client_turn_messages(messages: &[ClientMessage]) -> Result<Vec<ChatMessage>> {
    messages
        .iter()
        .map(|message| {
            if message.reasoning_content.is_some() && message.role != "assistant" {
                return Err(refuse(
                    "reasoning history requires assistant role",
                    "messages.reasoning_content",
                ));
            }
            Ok(ChatMessage {
                reasoning: message.reasoning_content.clone(),
                role: parse_role(&message.role)?,
                content: message.content.clone().unwrap_or_default(),
                tool_calls: message.tool_calls.clone(),
                tool_call_id: message.tool_call_id.clone(),
                attachments: Vec::new(),
            })
        })
        .collect()
}

async fn stored_history(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<LoadedHistory> {
    let Some(leaf) = current_active_leaf(db, authed, session_id).await? else {
        return Ok(LoadedHistory::from_client(Vec::new()));
    };
    let mut scoped = db.scope(authed).await?;
    let path = load_active_path_with_ids(&mut scoped, kek, authed, leaf).await?;
    scoped.commit().await?;
    Ok(LoadedHistory::from_stored(path))
}

pub(crate) async fn turn_messages(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    owner: HistoryOwner,
    body: &ChatCompletionBody,
) -> Result<LoadedHistory> {
    match owner {
        HistoryOwner::Client => {
            client_turn_messages(&body.messages).map(LoadedHistory::from_client)
        }
        HistoryOwner::Server => {
            let next = server_turn_message(body)?;
            let stored = stored_history(db, kek, authed, body.session_id).await?;
            Ok(stored.followed_by(next))
        }
    }
}

#[cfg(test)]
#[path = "turn_history_tests.rs"]
mod tests;

#[cfg(test)]
mod reasoning_round_trip_tests {
    use super::*;
    use crate::providers::openai_endpoints::OPENAI_FAMILY_ENDPOINTS;
    use crate::providers::{ChatRequest, ProviderExtras};
    use serde_json::json;

    #[test]
    fn opencode_reasoning_and_tool_history_round_trip_to_supported_provider_fields() {
        let raw = json!({
            "model":"fixture/model",
            "messages":[
                {"role":"user","content":"fixture"},
                {"role":"assistant","content":"prior answer","reasoning_content":"prior reasoning"},
                {"role":"assistant","content":null,"reasoning_content":"tool reasoning","tool_calls":[{"id":"call_fixture","type":"function","function":{"name":"read","arguments":"{}"}}]},
                {"role":"tool","tool_call_id":"call_fixture","content":"fixture result"}
            ],
            "tools":[{"type":"function","function":{"name":"read","parameters":{"type":"object"}}}]
        });
        let (parsed, _, _) = crate::routes::compat::parse_chat_body(
            crate::routes::compat::WireMode::OpenAi,
            &axum::http::HeaderMap::new(),
            raw,
        )
        .unwrap();
        let messages = client_turn_messages(&parsed.messages).unwrap();
        let request = ChatRequest {
            model: "fixture-model".into(),
            messages,
            tools: parsed.tools,
            ..Default::default()
        };
        for (provider, field) in [
            ("ollama", "reasoning"),
            ("deepseek", "reasoning_content"),
            ("openai-compatible", "reasoning_content"),
        ] {
            let (_, endpoint) = OPENAI_FAMILY_ENDPOINTS
                .iter()
                .find(|(id, _)| *id == provider)
                .unwrap();
            let body = crate::providers::openai::build_endpoint_body(
                &request,
                "fixture-model",
                &ProviderExtras::default(),
                endpoint,
            );
            assert_eq!(body["messages"][1][field], "prior reasoning");
            assert_eq!(body["messages"][2][field], "tool reasoning");
            assert_eq!(body["messages"][2]["tool_calls"][0]["id"], "call_fixture");
            assert_eq!(body["messages"][3]["tool_call_id"], "call_fixture");
            assert!(body["messages"][3].get(field).is_none());
            let other = if field == "reasoning" {
                "reasoning_content"
            } else {
                "reasoning"
            };
            assert!(body["messages"][2].get(other).is_none());
        }
    }

    #[test]
    fn native_client_history_cannot_put_reasoning_on_a_user_message() {
        let message = serde_json::from_value::<ClientMessage>(
            json!({"role":"user","content":"fixture","reasoning_content":"fixture reasoning"}),
        )
        .unwrap();
        assert!(client_turn_messages(&[message]).is_err());
    }

    #[test]
    fn registry_only_claims_plain_text_replay_for_explicit_adapters() {
        let registry = crate::providers::registry::build_registry().unwrap();
        for (id, _) in OPENAI_FAMILY_ENDPOINTS {
            assert_eq!(
                registry.get(id).unwrap().supports_reasoning_history(),
                matches!(id, "ollama" | "deepseek" | "openai-compatible")
            );
        }
        for id in [
            "anthropic",
            "google",
            "azure",
            "cohere",
            "google-vertex",
            "amazon-bedrock",
        ] {
            assert!(!registry.get(id).unwrap().supports_reasoning_history());
        }
    }
}
