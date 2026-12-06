use std::time::Duration;

use super::{OpenTracker, StreamOpen, open_chat_stream_tracked};
use crate::providers::{ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError};
use futures::stream::BoxStream;
use std::sync::Arc;
use uuid::Uuid;

struct SlowRateLimited;

#[async_trait::async_trait]
impl ChatProvider for SlowRateLimited {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        _req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        Err(ProviderError::RateLimited(Some(Duration::from_secs(60))))
    }
}

struct NeverAnswers;

#[async_trait::async_trait]
impl ChatProvider for NeverAnswers {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        _req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        futures::future::pending().await
    }
}

async fn open(provider: Arc<dyn ChatProvider>) -> (bool, OpenTracker) {
    let mut tracker = OpenTracker::default();
    let result = open_chat_stream_tracked(
        StreamOpen {
            provider: &provider,
            cred: &Credential::new(secrecy::SecretString::from("test-key".to_string())),
            chat_req: &ChatRequest::default(),
            request_id: Uuid::now_v7(),
            provider_id: "openai",
            model_id: "gpt-test",
            incoming_trace: None,
            retries_allowed: true,
        },
        &mut tracker,
    )
    .await;
    (result.is_err(), tracker)
}

#[tokio::test(start_paused = true)]
async fn an_open_that_only_ever_saw_rate_limits_is_free() {
    let (failed, tracker) = open(Arc::new(SlowRateLimited)).await;
    assert!(failed);
    assert!(!tracker.may_have_billed);
}

#[tokio::test(start_paused = true)]
async fn an_open_budget_that_ends_with_a_request_in_flight_may_have_billed() {
    let (failed, tracker) = open(Arc::new(NeverAnswers)).await;
    assert!(failed);
    assert!(tracker.may_have_billed);
}
