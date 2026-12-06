use std::sync::Mutex as StdMutex;
use std::sync::atomic::Ordering;

use async_trait::async_trait;
use futures::StreamExt;
use futures::stream::{self, BoxStream};
use secrecy::SecretString;

use super::*;
use crate::providers::{ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError};
use crate::web::test_admin::CountingAdmin;

const SUMMARY: &str = "## Compaction Summary\n\n### Session goal\n- ship it";
const SECRET: &str = "PROJECT-NIGHTJAR";
const MASK: &str = "[REDACTED]";

struct ScriptedProvider {
    seen: StdMutex<Vec<(String, Vec<String>)>>,
    failing: Vec<String>,
    reply: String,
}

impl ScriptedProvider {
    fn replying(reply: &str) -> Arc<Self> {
        Arc::new(Self {
            seen: StdMutex::new(Vec::new()),
            failing: Vec::new(),
            reply: reply.to_string(),
        })
    }

    fn failing_for(models: &[&str]) -> Arc<Self> {
        Arc::new(Self {
            seen: StdMutex::new(Vec::new()),
            failing: models.iter().map(|model| model.to_string()).collect(),
            reply: SUMMARY.to_string(),
        })
    }

    fn models(&self) -> Vec<String> {
        self.seen
            .lock()
            .expect("seen lock")
            .iter()
            .map(|(model, _)| model.clone())
            .collect()
    }

    fn every_message_sent(&self) -> Vec<String> {
        self.seen
            .lock()
            .expect("seen lock")
            .iter()
            .flat_map(|(_, messages)| messages.clone())
            .collect()
    }
}

#[async_trait]
impl ChatProvider for ScriptedProvider {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        req: ChatRequest,
    ) -> std::result::Result<
        BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
        ProviderError,
    > {
        self.seen.lock().expect("seen lock").push((
            req.model.clone(),
            req.messages.iter().map(|m| m.content.clone()).collect(),
        ));
        if self.failing.contains(&req.model) {
            return Err(ProviderError::ContextWindowExceeded);
        }
        Ok(stream::iter(vec![
            Ok(ChatEvent::Delta(self.reply.clone())),
            Ok(ChatEvent::Usage {
                prompt_tokens: 900,
                completion_tokens: 40,
                reasoning_tokens: None,
                cache_read_tokens: None,
                cache_write_tokens: None,
            }),
            Ok(ChatEvent::Done {
                finish_reason: "stop".into(),
            }),
        ])
        .boxed())
    }
}

struct NeedleScanner;

#[async_trait]
impl crate::content_dlp::ContentScanner for NeedleScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        _ctx: &gateway_core::content_dlp::DlpScanContext,
        inbound: &str,
    ) -> Result<gateway_core::content_dlp::ScanOutcome> {
        let redactions = inbound.matches(SECRET).count();
        Ok(gateway_core::content_dlp::ScanOutcome {
            text: inbound.replace(SECRET, MASK),
            reply_masker: if redactions > 0 {
                Some(Arc::new(NeedleMasker))
            } else {
                None
            },
            redactions,
        })
    }
}

struct NeedleMasker;

impl crate::content_dlp::ReplyMasker for NeedleMasker {
    fn mask(&self, text: &str) -> String {
        text.replace(SECRET, MASK)
    }

    fn stream(&self) -> Box<dyn crate::content_dlp::StreamMasker> {
        Box::new(gateway_core::content_dlp::PassthroughStream)
    }
}

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Some(Db::connect(&url, 8).await.expect("connect"))
}

fn kek() -> Arc<RootKek> {
    Arc::new(RootKek::from_secret(&SecretString::from("x".repeat(32))).expect("root kek"))
}

fn fake(model: &str) -> ModelInfo {
    ModelInfo {
        provider_id: "fake".into(),
        model_id: model.into(),
    }
}

fn fake_ref(model: &str) -> CompactionModelRef {
    CompactionModelRef {
        provider_id: "fake".into(),
        model_id: model.into(),
    }
}

async fn seed_session(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthContext,
    model: &ModelInfo,
    first_user: &str,
    last_prompt_tokens: i32,
) -> Uuid {
    let session_id = Uuid::new_v4();
    crate::routes::chat::ensure_session_provisioned(db, kek, authed, session_id)
        .await
        .expect("provision");
    let mut parent = None;
    let turns = [
        (MessageRole::User, first_user, 0),
        (MessageRole::Assistant, "a1", 20_000),
        (MessageRole::User, "u2", 0),
        (MessageRole::Assistant, "a2", 60_000),
        (MessageRole::User, "u3", 0),
        (MessageRole::Assistant, "a3", last_prompt_tokens),
        (MessageRole::User, "u4", 0),
    ];
    for (role, content, tokens) in turns {
        let id = crate::routes::chat::persist_message(
            db,
            authed,
            kek,
            crate::routes::chat::NewMessage {
                session_id,
                role,
                content,
                model,
                parent_id: parent,
                tokens_prompt: tokens,
                tokens_completion: 0,
                turn_parameters: None,
            },
        )
        .await
        .expect("persist");
        parent = Some(id);
    }
    session_id
}

async fn seed_long_session(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthContext,
    model: &ModelInfo,
) -> Uuid {
    seed_session(db, kek, authed, model, "u1", 110_000).await
}

async fn stored_path(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthContext,
    session_id: Uuid,
) -> Vec<(MessageRole, String)> {
    let mut scoped = db.scope(authed).await.expect("scope");
    let leaf = session_active_leaf(&mut scoped, session_id)
        .await
        .expect("leaf")
        .expect("leaf set");
    let path = load_active_path_messages(&mut scoped, kek, authed, leaf)
        .await
        .expect("path");
    scoped.commit().await.expect("commit");
    path.iter()
        .map(|message| (message.role, message.content.clone()))
        .collect()
}

fn admin_with_credential() -> CountingAdmin {
    let admin = CountingAdmin::serving(None);
    admin.serve_credential(Some("sk-test"));
    admin.serve_quota(Some(crate::admin::QuotaCheck::allowing()));
    admin
}

fn over_quota_admin() -> CountingAdmin {
    let admin = CountingAdmin::serving(None);
    admin.serve_credential(Some("sk-test"));
    admin.serve_quota(Some(
        serde_json::from_value(serde_json::json!({
            "allowed": false,
            "remainingTokens": null,
            "code": "quota_exceeded",
            "limit": { "name": "Team", "kind": "tokens", "blockedUntil": "2026-11-01T00:00:00Z" }
        }))
        .expect("quota fixture"),
    ));
    admin
}

#[path = "session_compaction_db_cases_tests.rs"]
mod cases;
