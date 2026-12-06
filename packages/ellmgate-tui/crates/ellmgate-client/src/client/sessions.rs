use std::collections::HashSet;

use anyhow::Result;
use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::session::{
    AgentSession, Checkpoint, CompactSessionRequest, CreateCheckpointRequest, CreateSessionRequest,
    FileChange, ForkSessionRequest, RewindRequest, SessionActivity, UpdateSessionRequest,
};

use super::call::{accept, decode};
use super::{Client, segment};

const PAGE_LIMIT: &str = "200";

fn session_path(session_id: &str, rest: &str) -> String {
    format!("/sessions/{}{rest}", segment(session_id))
}

impl Client {
    pub async fn list_sessions(&self) -> Result<Vec<AgentSession>> {
        self.pages("/sessions", &[("limit", PAGE_LIMIT)], "listSessions")
            .await
    }

    pub async fn get_session(&self, session_id: &str) -> Result<AgentSession> {
        decode(self.get(&session_path(session_id, "")), "getSession").await
    }

    pub async fn messages(&self, session_id: &str) -> Result<Vec<SessionMessage>> {
        let mut messages: Vec<SessionMessage> = self
            .pages(
                &session_path(session_id, "/messages"),
                &[("limit", PAGE_LIMIT)],
                "listMessages",
            )
            .await?;
        messages.sort_by_key(SessionMessage::order);
        Ok(messages)
    }

    pub async fn session_changes(&self, session_id: &str) -> Result<Vec<FileChange>> {
        self.list(
            &session_path(session_id, "/changes"),
            &[],
            "listSessionChanges",
        )
        .await
    }

    pub async fn live_busy_sessions(&self) -> Result<HashSet<String>> {
        let activity: Vec<SessionActivity> = self
            .list("/session-activity", &[], "listSessionActivity")
            .await?;
        Ok(activity
            .into_iter()
            .filter(|state| !matches!(state, SessionActivity::Idle(_)))
            .map(|state| state.session_id().to_string())
            .collect())
    }

    pub async fn recoverable_sessions(&self) -> Result<Vec<String>> {
        let sessions: Vec<AgentSession> = self
            .pages("/sessions", &[("recoverable", "true")], "listSessions")
            .await?;
        Ok(sessions.into_iter().map(|session| session.id).collect())
    }

    pub async fn create_session(&self) -> Result<AgentSession> {
        let body = CreateSessionRequest {
            parent_id: None,
            title: None,
            tool_rules: None,
        };
        decode(
            self.request(reqwest::Method::POST, "/sessions")
                .json(&body)
                .idempotent(),
            "createSession",
        )
        .await
    }

    pub async fn fork_session(
        &self,
        session_id: &str,
        message_id: Option<&str>,
    ) -> Result<AgentSession> {
        let body = ForkSessionRequest {
            message_id: message_id.map(str::to_string),
        };
        decode(
            self.request(reqwest::Method::POST, &session_path(session_id, "/forks"))
                .json(&body)
                .idempotent(),
            "forkSession",
        )
        .await
    }

    pub async fn delete_session(&self, session_id: &str) -> Result<()> {
        accept(
            self.request(reqwest::Method::DELETE, &session_path(session_id, "")),
            "deleteSession",
        )
        .await
    }

    pub async fn rename_session(&self, session_id: &str, title: &str) -> Result<()> {
        let body = UpdateSessionRequest {
            title: Some(title.to_string()),
            archived_at: None,
        };
        accept(
            self.request(reqwest::Method::PATCH, &session_path(session_id, ""))
                .json(&body),
            "updateSession",
        )
        .await
    }

    pub async fn compact_session(
        &self,
        session_id: &str,
        provider_id: &str,
        model_id: &str,
    ) -> Result<()> {
        let body = CompactSessionRequest {
            provider_id: provider_id.to_string(),
            model_id: model_id.to_string(),
            automatic: Some(false),
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/compactions"),
            )
            .json(&body)
            .idempotent(),
            "compactSession",
        )
        .await
    }

    pub async fn rewind_session(&self, session_id: &str, message_id: &str) -> Result<()> {
        let body = RewindRequest {
            message_id: message_id.to_string(),
            block_id: None,
        };
        accept(
            self.request(reqwest::Method::POST, &session_path(session_id, "/rewind"))
                .json(&body),
            "rewindSession",
        )
        .await
    }

    pub async fn undo_rewind(&self, session_id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::DELETE,
                &session_path(session_id, "/rewind"),
            ),
            "undoRewind",
        )
        .await
    }

    pub async fn list_checkpoints(&self, session_id: &str) -> Result<Vec<Checkpoint>> {
        self.pages(
            &session_path(session_id, "/checkpoints"),
            &[("limit", PAGE_LIMIT)],
            "listCheckpoints",
        )
        .await
    }

    pub async fn create_checkpoint(
        &self,
        session_id: &str,
        message_id: &str,
        name: &str,
    ) -> Result<()> {
        let body = CreateCheckpointRequest {
            message_id: message_id.to_string(),
            name: name.to_string(),
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/checkpoints"),
            )
            .json(&body)
            .idempotent(),
            "createCheckpoint",
        )
        .await
    }

    pub async fn restore_checkpoint(&self, session_id: &str, checkpoint_id: &str) -> Result<()> {
        let rest = format!("/checkpoints/{}/restoration", segment(checkpoint_id));
        accept(
            self.request(reqwest::Method::POST, &session_path(session_id, &rest)),
            "restoreCheckpoint",
        )
        .await
    }

    pub async fn delete_checkpoint(&self, session_id: &str, checkpoint_id: &str) -> Result<()> {
        let rest = format!("/checkpoints/{}", segment(checkpoint_id));
        accept(
            self.request(reqwest::Method::DELETE, &session_path(session_id, &rest)),
            "deleteCheckpoint",
        )
        .await
    }

    pub async fn cancel_turn(&self, session_id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/turns/current/cancellation"),
            ),
            "cancelTurn",
        )
        .await
    }
}
