use async_trait::async_trait;
use futures::stream::BoxStream;

use super::{ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError};

pub struct NotYetWiredProvider {
    label: &'static str,
}

impl NotYetWiredProvider {
    pub const fn new(label: &'static str) -> Self {
        Self { label }
    }
}

#[async_trait]
impl ChatProvider for NotYetWiredProvider {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        _req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        tracing::warn!(
            adapter = self.label,
            "provider adapter is not available in this build"
        );
        Err(ProviderError::NotConfigured(
            "provider adapter is not available in this build",
        ))
    }
}
