use std::collections::BTreeSet;
use std::time::Duration;

use async_trait::async_trait;
use secrecy::{ExposeSecret, SecretString};
use tokio::sync::Mutex;

use super::anchor::ConsoleAnchor;
use super::error::TrustSyncError;
use super::fetch::{Fetched, MAX_IDENTITY_DOCUMENT_BYTES, fetch_bounded};
use super::model::{TrustedIssuersDocument, parse_document};
use super::signature::{TrustAnchor, verify};

const TRUSTED_ISSUERS_PATH: &str = "/internal/v1/gateway/trusted-issuers";

#[async_trait]
pub trait TrustedIssuerSource: Send + Sync {
    async fn fetch(&self) -> Result<TrustedIssuersDocument, TrustSyncError>;
}

#[derive(Debug, Clone)]
pub enum TrustVerification {
    Pinned(TrustAnchor),
    Unsigned,
}

#[derive(Debug)]
struct PinnedState {
    pinned: TrustAnchor,
    current: TrustAnchor,
    newest_iat: u64,
    newest_body: Option<String>,
}

pub struct HttpTrustedIssuerSource {
    url: String,
    service_token: SecretString,
    http: reqwest::Client,
    pinned: Option<Mutex<PinnedState>>,
    anchor: ConsoleAnchor,
}

fn unverified(reason: impl std::fmt::Display) -> TrustSyncError {
    TrustSyncError::Unverified(reason.to_string())
}

impl HttpTrustedIssuerSource {
    pub fn new(
        admin_console_url: &str,
        service_token: SecretString,
        verification: TrustVerification,
    ) -> Result<Self, reqwest::Error> {
        let http = crate::outbound::client_builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let pinned = match verification {
            TrustVerification::Pinned(anchor) => Some(Mutex::new(PinnedState {
                pinned: anchor.clone(),
                current: anchor,
                newest_iat: 0,
                newest_body: None,
            })),
            TrustVerification::Unsigned => None,
        };
        Ok(Self {
            url: format!(
                "{}{TRUSTED_ISSUERS_PATH}",
                admin_console_url.trim_end_matches('/')
            ),
            service_token,
            http,
            pinned,
            anchor: ConsoleAnchor::new(),
        })
    }

    #[must_use]
    pub fn publishing_to(self, anchor: ConsoleAnchor) -> Self {
        Self { anchor, ..self }
    }

    async fn verified_document(
        &self,
        body: &[u8],
        signature: Option<&str>,
    ) -> Result<TrustedIssuersDocument, TrustSyncError> {
        let Some(pinned) = &self.pinned else {
            return parse_document(body);
        };
        let raw = std::str::from_utf8(body).map_err(|_| unverified("document is not UTF-8"))?;
        let mut state = pinned.lock().await;
        let verified =
            verify(signature, raw, &state.current, crate::clock::unix_now()).map_err(unverified)?;
        let document = parse_document(body)?;
        if verified.envelope.version != document.revision {
            return Err(unverified("signature names a different revision"));
        }
        let same_second_change = verified.envelope.iat == state.newest_iat
            && state
                .newest_body
                .as_deref()
                .is_some_and(|accepted| accepted != verified.envelope.body_sha256);
        if verified.envelope.iat < state.newest_iat || same_second_change {
            return Err(unverified("document is older than one already accepted"));
        }
        state.newest_iat = verified.envelope.iat;
        state.newest_body = Some(verified.envelope.body_sha256.clone());
        state.current = state.pinned.merged_with(&verified.anchor);
        let announced: BTreeSet<String> = verified
            .envelope
            .next
            .iter()
            .chain(verified.envelope.chain.iter().flatten())
            .map(|link| link.kid.clone())
            .collect();
        self.anchor.publish(&state.current, &announced);
        Ok(document)
    }
}

#[async_trait]
impl TrustedIssuerSource for HttpTrustedIssuerSource {
    async fn fetch(&self) -> Result<TrustedIssuersDocument, TrustSyncError> {
        let request = crate::request_correlation::house(crate::gateway_identity::identify(
            self.http.get(&self.url),
        ))
        .header(
            "authorization",
            format!("Bearer {}", self.service_token.expose_secret()),
        );
        match fetch_bounded(request, MAX_IDENTITY_DOCUMENT_BYTES).await {
            Fetched::Body { body, signature } => {
                self.verified_document(&body, signature.as_deref()).await
            }
            Fetched::Status {
                retry_after: Some(wait),
                ..
            } => Err(TrustSyncError::RetryAfter(wait)),
            Fetched::Status { status, .. } => Err(TrustSyncError::Unavailable(format!(
                "admin console answered {status}"
            ))),
            Fetched::Failed => Err(TrustSyncError::Unavailable(
                "admin console could not be reached".to_string(),
            )),
        }
    }
}
