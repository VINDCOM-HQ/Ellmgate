use std::collections::VecDeque;
use std::sync::Mutex;

use async_trait::async_trait;
use futures::StreamExt;
use futures::stream::{self, BoxStream};

use crate::providers::{
    ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError, ProviderExtras,
};

pub type Script = Vec<std::result::Result<ChatEvent, ProviderError>>;

#[derive(Default)]
pub struct ScriptedProvider {
    scripts: Mutex<VecDeque<Script>>,
    pub requests: Mutex<Vec<ChatRequest>>,
    pub extras: Mutex<Vec<ProviderExtras>>,
    stall_after_script: bool,
    open_errors: Mutex<VecDeque<ProviderError>>,
    hang_on_open: bool,
}

impl ScriptedProvider {
    pub fn with_scripts(scripts: Vec<Script>) -> Self {
        Self {
            scripts: Mutex::new(scripts.into()),
            requests: Mutex::new(Vec::new()),
            extras: Mutex::new(Vec::new()),
            stall_after_script: false,
            open_errors: Mutex::new(VecDeque::new()),
            hang_on_open: false,
        }
    }

    pub fn hanging_open() -> Self {
        Self {
            hang_on_open: true,
            ..Self::default()
        }
    }

    pub fn failing_open(errors: Vec<ProviderError>) -> Self {
        Self {
            open_errors: Mutex::new(errors.into()),
            ..Self::default()
        }
    }

    pub fn stalling_after(scripts: Vec<Script>) -> Self {
        Self {
            stall_after_script: true,
            ..Self::with_scripts(scripts)
        }
    }

    pub fn calls(&self) -> usize {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }
}

#[async_trait]
impl ChatProvider for ScriptedProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    async fn chat_stream_tuned(
        &self,
        creds: &Credential,
        req: ChatRequest,
        extras: ProviderExtras,
    ) -> std::result::Result<
        BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
        ProviderError,
    > {
        self.extras
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(extras);
        self.chat_stream(creds, req).await
    }

    async fn chat_stream(
        &self,
        _creds: &Credential,
        req: ChatRequest,
    ) -> std::result::Result<
        BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
        ProviderError,
    > {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(req);
        if self.hang_on_open {
            return futures::future::pending().await;
        }
        if let Some(error) = self
            .open_errors
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pop_front()
        {
            return Err(error);
        }
        let script = self
            .scripts
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pop_front()
            .unwrap_or_default();
        if self.stall_after_script {
            return Ok(stream::iter(script).chain(stream::pending()).boxed());
        }
        Ok(stream::iter(script).boxed())
    }
}

pub fn usage(
    prompt_tokens: u32,
    completion_tokens: u32,
) -> std::result::Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::Usage {
        prompt_tokens,
        completion_tokens,
        reasoning_tokens: None,
        cache_read_tokens: None,
        cache_write_tokens: None,
    })
}

pub fn done(reason: &str) -> std::result::Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::Done {
        finish_reason: reason.into(),
    })
}

pub fn tool_call(id: &str, name: &str) -> std::result::Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::ToolCall {
        id: id.into(),
        name: name.into(),
        arguments: "{}".into(),
    })
}
