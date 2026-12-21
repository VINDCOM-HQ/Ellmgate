use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use futures::stream::{BoxStream, StreamExt};
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode as jwt_encode};
use moka::future::Cache;
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::{debug, warn};

use super::common::{EgressPolicy, http_client, map_send_error, validate_base_url};
use super::google::{GeminiChunk, StreamState, build_gemini_body_tuned};
use super::upstream_error::{ErrorDialect, rejection};
use super::upstream_sse::upstream_events;
use super::{
    ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError, ProviderExtras, UpstreamFault,
};

const SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const DEFAULT_TOKEN_TTL: Duration = Duration::from_secs(3000);
const VENDOR_SUFFIXES: &[&str] = &[".googleapis.com"];

pub struct VertexProvider {
    http: reqwest::Client,
    tokens: Cache<String, Arc<CachedToken>>,
}

struct CachedToken {
    access_token: SecretString,
    expires_at: SystemTime,
}

impl VertexProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
            tokens: Cache::builder()
                .time_to_live(DEFAULT_TOKEN_TTL)
                .max_capacity(1024)
                .build(),
        })
    }

    async fn access_token(&self, sa: &ServiceAccount) -> Result<SecretString, ProviderError> {
        if let Some(cached) = self.tokens.get(&sa.client_email).await
            && cached.expires_at > SystemTime::now() + Duration::from_secs(30)
        {
            return Ok(cached.access_token.clone());
        }
        let token = self.exchange(sa).await?;
        let expires_at = SystemTime::now() + DEFAULT_TOKEN_TTL;
        self.tokens
            .insert(
                sa.client_email.clone(),
                Arc::new(CachedToken {
                    access_token: token.clone(),
                    expires_at,
                }),
            )
            .await;
        Ok(token)
    }

    async fn exchange(&self, sa: &ServiceAccount) -> Result<SecretString, ProviderError> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| ProviderError::Upstream(UpstreamFault::CredentialNotPrepared))?
            .as_secs() as i64;

        let claims = JwtClaims {
            iss: sa.client_email.clone(),
            scope: SCOPE.to_string(),
            aud: TOKEN_URL.to_string(),
            iat: now,
            exp: now + 3600,
        };

        let key = EncodingKey::from_rsa_pem(sa.private_key.as_bytes()).map_err(|_| {
            ProviderError::NotConfigured("vertex service-account private_key is not an RSA PEM key")
        })?;
        let assertion = jwt_encode(&Header::new(Algorithm::RS256), &claims, &key)
            .map_err(|_| ProviderError::Upstream(UpstreamFault::CredentialNotPrepared))?;

        let params = [
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", assertion.as_str()),
        ];

        let response = self
            .http
            .post(TOKEN_URL)
            .form(&params)
            .send()
            .await
            .map_err(map_send_error)?;

        if !response.status().is_success() {
            warn!(
                status = response.status().as_u16(),
                "vertex token exchange failed"
            );
            return Err(ProviderError::Unauthorized);
        }

        let body: TokenResponse = response
            .json()
            .await
            .map_err(|_| ProviderError::Upstream(UpstreamFault::UnreadableReply))?;
        Ok(SecretString::from(body.access_token))
    }
}

#[async_trait]
impl ChatProvider for VertexProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    async fn chat_stream(
        &self,
        creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        self.chat_stream_tuned(creds, req, ProviderExtras::default())
            .await
    }

    async fn chat_stream_tuned(
        &self,
        creds: &Credential,
        req: ChatRequest,
        extras: ProviderExtras,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        let sa: ServiceAccount =
            serde_json::from_str(creds.expose().expose_secret()).map_err(|_| {
                ProviderError::NotConfigured("vertex credential must be service-account JSON")
            })?;

        let base = creds
            .base_url
            .as_deref()
            .ok_or(ProviderError::NotConfigured(
                "vertex requires base_url (e.g. https://us-central1-aiplatform.googleapis.com)",
            ))?
            .trim_end_matches('/');

        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;

        let location = parse_location_from_host(base).ok_or(ProviderError::NotConfigured(
            "vertex base_url hostname must start with '<region>-aiplatform'",
        ))?;

        let token = self.access_token(&sa).await?;

        let url = format!(
            "{base}/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:streamGenerateContent?alt=sse",
            project = sa.project_id,
            location = location,
            model = req.model,
        );

        let body = build_gemini_body_tuned(&req, &extras)?;

        let response = self
            .http
            .post(&url)
            .bearer_auth(token.expose_secret())
            .header("accept", "text/event-stream")
            .json(&body)
            .headers(crate::trace_context::outbound_headers())
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("vertex", ErrorDialect::Google, response).await);
        }

        let mut upstream = upstream_events(response)?;
        let (tx, rx) = mpsc::channel::<Result<ChatEvent, ProviderError>>(16);
        tokio::spawn(async move {
            let mut state = StreamState::default();
            while let Some(frame) = upstream.next().await {
                let frame = match frame {
                    Ok(f) => f,
                    Err(e) => {
                        warn!(error = %e, "vertex sse frame error");
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                };
                let data = frame.data.trim();
                if data.is_empty() {
                    continue;
                }
                match serde_json::from_str::<GeminiChunk>(data) {
                    Ok(chunk) if chunk.unambiguous(data) => {
                        let events = state.collect(chunk);
                        for ev in events {
                            if tx.send(ev).await.is_err() {
                                return;
                            }
                        }
                    }
                    _ => {
                        debug!("vertex chunk could not be parsed");
                        let _ = tx.send(Err(crate::client_tools::invalid_call())).await;
                        return;
                    }
                }
            }
        });

        Ok(ReceiverStream::new(rx).boxed())
    }
}

const VERTEX_HOST_SUFFIX: &str = "-aiplatform.googleapis.com";

fn parse_location_from_host(base_url: &str) -> Option<String> {
    let parsed = url::Url::parse(base_url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed
        .host_str()?
        .trim_end_matches('.')
        .to_ascii_lowercase();

    let region = host.strip_suffix(VERTEX_HOST_SUFFIX)?;
    if region.is_empty() || region.contains('.') {
        return None;
    }
    Some(region.to_string())
}

#[derive(Deserialize)]
struct ServiceAccount {
    client_email: String,
    private_key: String,
    project_id: String,
}

#[derive(serde::Serialize)]
struct JwtClaims {
    iss: String,
    scope: String,
    aud: String,
    iat: i64,
    exp: i64,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{ChatMessage, MessageRole};

    #[test]
    fn build_gemini_body_gates_thinking_config_for_vertex() {
        let non_thinking = ChatRequest {
            model: "gemini-2.0-flash".into(),
            messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
            temperature: None,
            max_tokens: None,
            tools: None,
            ..Default::default()
        };
        let body = super::super::google::build_gemini_body(&non_thinking).expect("body");
        assert!(
            body["generationConfig"].get("thinkingConfig").is_none(),
            "vertex gemini-2.0-flash must not carry thinkingConfig"
        );

        let thinking = ChatRequest {
            model: "gemini-2.5-flash".into(),
            messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
            temperature: None,
            max_tokens: None,
            tools: None,
            ..Default::default()
        };
        let body = super::super::google::build_gemini_body(&thinking).expect("body");
        assert_eq!(
            body["generationConfig"]["thinkingConfig"]["includeThoughts"],
            true
        );
    }

    #[test]
    fn parses_location_from_valid_regional_host() {
        assert_eq!(
            parse_location_from_host("https://us-central1-aiplatform.googleapis.com"),
            Some("us-central1".to_string()),
        );
        assert_eq!(
            parse_location_from_host("https://europe-west1-aiplatform.googleapis.com/"),
            Some("europe-west1".to_string()),
        );
        assert_eq!(
            parse_location_from_host(
                "https://asia-northeast1-aiplatform.googleapis.com/v1/projects/p"
            ),
            Some("asia-northeast1".to_string()),
        );
    }

    #[test]
    fn rejects_global_host_without_region() {
        assert_eq!(
            parse_location_from_host("https://aiplatform.googleapis.com"),
            None
        );
    }

    #[test]
    fn rejects_http_scheme() {
        assert_eq!(
            parse_location_from_host("http://us-central1-aiplatform.googleapis.com"),
            None,
        );
    }

    #[test]
    fn rejects_lookalike_vendor_host() {
        assert_eq!(
            parse_location_from_host("https://us-central1-aiplatform.attacker.com"),
            None,
        );
    }

    #[test]
    fn rejects_suffix_smuggling() {
        assert_eq!(
            parse_location_from_host("https://us-central1-aiplatform.googleapis.com.attacker.com"),
            None,
        );
    }

    #[test]
    fn rejects_multi_label_region() {
        assert_eq!(
            parse_location_from_host("https://evil.com.us-central1-aiplatform.googleapis.com"),
            None,
        );
    }

    #[test]
    fn rejects_path_embedded_host() {
        assert_eq!(
            parse_location_from_host("https://attacker.com/us-central1-aiplatform.googleapis.com"),
            None,
        );
    }

    #[test]
    fn rejects_userinfo_host_spoof() {
        assert_eq!(
            parse_location_from_host("https://us-central1-aiplatform.googleapis.com@attacker.com"),
            None,
        );
    }

    #[test]
    fn rejects_empty_region() {
        assert_eq!(
            parse_location_from_host("https://-aiplatform.googleapis.com"),
            None,
        );
    }
}
