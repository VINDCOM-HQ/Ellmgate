use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use futures::StreamExt as _;
use futures::stream::BoxStream;
use secrecy::SecretString;

use crate::admin::ServiceTier;
use crate::providers::{
    ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError, ProviderExtras,
    ProviderRegistry,
};

#[derive(Default)]
struct Recording {
    models: Mutex<Vec<String>>,
}

#[async_trait]
impl ChatProvider for Recording {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        self.models
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(req.model);
        Ok(futures::stream::empty().boxed())
    }
}

struct Marker;

#[async_trait]
impl ChatProvider for Marker {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        _req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        Err(ProviderError::Rejected)
    }
}

fn credential() -> Credential {
    Credential::new(SecretString::from("key"))
}

#[tokio::test]
async fn a_provider_without_extras_support_drops_them_and_still_answers() {
    let provider = Recording::default();
    let extras = ProviderExtras {
        top_k: Some(5),
        service_tier: Some(ServiceTier::Flex),
        ..ProviderExtras::default()
    };
    let request = ChatRequest {
        model: "m".into(),
        ..ChatRequest::default()
    };
    assert!(
        provider
            .chat_stream_tuned(&credential(), request, extras)
            .await
            .is_ok()
    );
    assert_eq!(
        *provider
            .models
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
        vec!["m".to_string()]
    );
}

#[test]
fn extras_are_empty_by_default() {
    assert!(ProviderExtras::default().is_empty());
    assert!(
        !ProviderExtras {
            safe_prompt: Some(false),
            ..ProviderExtras::default()
        }
        .is_empty()
    );
}

#[tokio::test]
async fn replacing_one_entry_keeps_the_others_and_the_original_registry() {
    let shared: Arc<dyn ChatProvider> = Arc::new(Recording::default());
    let mut registry = ProviderRegistry::new();
    registry.insert_many(&["openai", "groq"], shared.clone());
    let replaced = registry
        .replacing("openai", |_| Arc::new(Marker))
        .expect("openai is registered");
    let request = || ChatRequest {
        model: "m".into(),
        ..ChatRequest::default()
    };
    let swapped = replaced.get("openai").expect("openai");
    assert!(matches!(
        swapped.chat_stream(&credential(), request()).await,
        Err(ProviderError::Rejected)
    ));
    let kept = replaced.get("groq").expect("groq");
    assert!(kept.chat_stream(&credential(), request()).await.is_ok());
    let original = registry.get("openai").expect("original openai");
    assert!(original.chat_stream(&credential(), request()).await.is_ok());
}

#[test]
fn replacing_an_unknown_provider_is_none() {
    let registry = ProviderRegistry::new();
    assert!(registry.replacing("missing", |inner| inner).is_none());
}
