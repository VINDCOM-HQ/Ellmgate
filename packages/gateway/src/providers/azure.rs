use async_trait::async_trait;
use futures::stream::BoxStream;
use secrecy::ExposeSecret;

use super::common::{
    EgressPolicy, http_client, json_body, map_send_error, spawn_openai_stream, validate_base_url,
};
use super::openai::{
    OpenAiEmbeddingsReply, build_body_with_attachments, build_embeddings_body,
    parse_embeddings_response,
};
use super::responses::{build_responses_body, requires_responses_api, spawn_responses_stream};
use super::upstream_error::{ErrorDialect, rejection};
use super::{
    ChatEvent, ChatProvider, ChatRequest, Credential, EmbeddingsRequest, EmbeddingsResponse,
    ProviderError,
};

const VENDOR_SUFFIXES: &[&str] = &[
    ".openai.azure.com",
    ".cognitiveservices.azure.com",
    ".services.ai.azure.com",
    ".azure-api.net",
];

pub struct AzureOpenAiProvider {
    http: reqwest::Client,
}

impl AzureOpenAiProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
        })
    }
}

#[async_trait]
impl ChatProvider for AzureOpenAiProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    async fn chat_stream(
        &self,
        creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        let base = creds
            .base_url
            .as_deref()
            .ok_or(ProviderError::NotConfigured(
                "azure requires base_url (e.g. https://RES.openai.azure.com)",
            ))?
            .trim_end_matches('/');

        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;

        let use_responses = requires_responses_api(&req);
        let (url, body) = if use_responses {
            let url = configured_endpoint_url(base, "responses", None)
                .unwrap_or_else(|| format!("{base}/openai/v1/responses"));
            (url, build_responses_body(&req, &req.model))
        } else {
            match configured_endpoint_url(base, "chat/completions", pinned_api_version(creds)) {
                Some(url) => (url, build_body_with_attachments(&req, &req.model)),
                None => match pinned_api_version(creds) {
                    Some(version) => (
                        format!(
                            "{base}/openai/deployments/{deployment}/chat/completions?api-version={version}",
                            deployment = req.model,
                        ),
                        build_body_with_attachments(&req, ""),
                    ),
                    None => (
                        format!("{base}/openai/v1/chat/completions"),
                        build_body_with_attachments(&req, &req.model),
                    ),
                },
            }
        };

        let response = self
            .http
            .post(&url)
            .header("api-key", creds.expose().expose_secret())
            .header("accept", "text/event-stream")
            .json(&body)
            .headers(crate::trace_context::outbound_headers())
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("azure", ErrorDialect::OpenAi, response).await);
        }

        if use_responses {
            spawn_responses_stream(response, "azure")
        } else {
            spawn_openai_stream(response, "azure")
        }
    }

    async fn embeddings(
        &self,
        creds: &Credential,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let base = creds
            .base_url
            .as_deref()
            .ok_or(ProviderError::NotConfigured(
                "azure requires base_url (e.g. https://RES.openai.azure.com)",
            ))?
            .trim_end_matches('/');

        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;

        let (url, body) = match configured_endpoint_url(
            base,
            "embeddings",
            pinned_api_version(creds),
        ) {
            Some(url) => (url, build_embeddings_body(&req, &req.model)),
            None => match pinned_api_version(creds) {
                Some(version) => (
                    format!(
                        "{base}/openai/deployments/{deployment}/embeddings?api-version={version}",
                        deployment = req.model,
                    ),
                    build_embeddings_body(&req, ""),
                ),
                None => (
                    format!("{base}/openai/v1/embeddings"),
                    build_embeddings_body(&req, &req.model),
                ),
            },
        };

        let response = self
            .http
            .post(&url)
            .header("api-key", creds.expose().expose_secret())
            .json(&body)
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("azure", ErrorDialect::OpenAi, response).await);
        }

        let reply: OpenAiEmbeddingsReply = json_body(response).await?;
        Ok(parse_embeddings_response(reply))
    }
}

fn pinned_api_version(creds: &Credential) -> Option<&str> {
    creds
        .api_version
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

fn configured_endpoint_url(
    base: &str,
    endpoint: &str,
    api_version: Option<&str>,
) -> Option<String> {
    let path = base.split('?').next().unwrap_or(base).trim_end_matches('/');
    let has_query = base.contains('?');

    if path.ends_with(&format!("/{endpoint}")) {
        if has_query {
            return Some(base.to_string());
        }
        return Some(match api_version {
            Some(version) => format!("{path}?api-version={version}"),
            None => path.to_string(),
        });
    }

    if path.ends_with("/openai/v1") {
        return Some(format!("{path}/{endpoint}"));
    }

    None
}

#[cfg(test)]
mod tests {
    use super::configured_endpoint_url;

    #[test]
    fn host_only_base_uses_default_paths() {
        assert_eq!(
            configured_endpoint_url("https://res.openai.azure.com", "responses", None),
            None
        );
        assert_eq!(
            configured_endpoint_url(
                "https://res.openai.azure.com",
                "chat/completions",
                Some("2024-10-21")
            ),
            None
        );
    }

    #[test]
    fn v1_surface_base_appends_only_the_endpoint() {
        assert_eq!(
            configured_endpoint_url(
                "https://res.services.ai.azure.com/openai/v1",
                "responses",
                None
            )
            .as_deref(),
            Some("https://res.services.ai.azure.com/openai/v1/responses")
        );
        assert_eq!(
            configured_endpoint_url(
                "https://res.services.ai.azure.com/openai/v1/",
                "chat/completions",
                None
            )
            .as_deref(),
            Some("https://res.services.ai.azure.com/openai/v1/chat/completions")
        );
    }

    #[test]
    fn explicit_endpoint_base_is_used_as_is() {
        assert_eq!(
            configured_endpoint_url(
                "https://res.services.ai.azure.com/openai/v1/responses",
                "responses",
                None
            )
            .as_deref(),
            Some("https://res.services.ai.azure.com/openai/v1/responses")
        );
        assert_eq!(
            configured_endpoint_url(
                "https://apim.example.azure-api.net/proxy/chat/completions",
                "chat/completions",
                None
            )
            .as_deref(),
            Some("https://apim.example.azure-api.net/proxy/chat/completions")
        );
    }

    #[test]
    fn explicit_endpoint_base_gains_pinned_api_version_when_no_query() {
        assert_eq!(
            configured_endpoint_url(
                "https://res.openai.azure.com/openai/deployments/gpt53/chat/completions",
                "chat/completions",
                Some("2024-10-21")
            )
            .as_deref(),
            Some(
                "https://res.openai.azure.com/openai/deployments/gpt53/chat/completions?api-version=2024-10-21"
            )
        );
    }

    #[test]
    fn explicit_endpoint_base_with_query_is_untouched() {
        assert_eq!(
            configured_endpoint_url(
                "https://res.openai.azure.com/openai/deployments/gpt53/chat/completions?api-version=2024-06-01",
                "chat/completions",
                Some("2024-10-21")
            )
            .as_deref(),
            Some("https://res.openai.azure.com/openai/deployments/gpt53/chat/completions?api-version=2024-06-01")
        );
    }

    #[test]
    fn mismatched_endpoint_base_falls_back_to_default_paths() {
        assert_eq!(
            configured_endpoint_url(
                "https://res.services.ai.azure.com/openai/v1/responses",
                "embeddings",
                None
            ),
            None
        );
    }
}
