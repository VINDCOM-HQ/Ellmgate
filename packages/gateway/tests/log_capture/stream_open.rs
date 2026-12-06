use std::sync::Arc;

use ellmgate_gateway::providers::{
    ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError,
};
use ellmgate_gateway::routes::chat::testing::{ProviderOpen, open_provider_stream};
use futures::stream::BoxStream;
use uuid::Uuid;

use crate::capture::{capture, install};

struct Misconfigured;

#[async_trait::async_trait]
impl ChatProvider for Misconfigured {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        _req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        Err(ProviderError::NotConfigured("bedrock credential is empty"))
    }
}

#[tokio::test]
async fn a_misconfigured_provider_logs_its_reason_with_the_request_context() {
    install();
    let logs = capture();
    let provider: Arc<dyn ChatProvider> = Arc::new(Misconfigured);
    let request_id = Uuid::now_v7();
    let (result, may_have_billed) = open_provider_stream(ProviderOpen {
        provider: &provider,
        cred: &Credential::new(secrecy::SecretString::from(
            "sk-live-SECRETVALUE".to_string(),
        ))
        .with_base_url("https://user:pw@bedrock.example/path?key=SECRETQUERY"),
        chat_req: &ChatRequest::default(),
        request_id,
        provider_id: "bedrock",
        model_id: "anthropic.claude-3-haiku",
    })
    .await;
    assert!(matches!(result, Err(ProviderError::NotConfigured(_))));
    assert!(!may_have_billed);
    let text = logs.text();
    assert!(text.contains("bedrock credential is empty"), "{text}");
    assert!(text.contains(&request_id.to_string()), "{text}");
    assert!(text.contains("provider=bedrock"), "{text}");
    assert!(text.contains("model=anthropic.claude-3-haiku"), "{text}");
    assert!(!text.contains("SECRETVALUE"), "{text}");
    assert!(!text.contains("SECRETQUERY"), "{text}");
}
