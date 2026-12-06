use std::time::Duration;

use reqwest::StatusCode;
use secrecy::{ExposeSecret, SecretString};

use super::model::{FeedPage, FeedPosition, parse_feed};
use super::store::RETENTION_SECONDS;
use crate::trusted_issuers::anchor::ConsoleAnchor;
use crate::trusted_issuers::fetch::{Fetched, fetch_bounded};
use crate::trusted_issuers::signed_document::{Expectation, TrustScope, verify_signed};

pub const FEED_PATH: &str = "/internal/v1/gateway/enrollment-revocations";
pub const PAGE_LIMIT: usize = 500;
const MAX_FEED_BYTES: usize = 2 * 1024 * 1024;
const RESPONSE_TTL_SECONDS: u64 = 300;

const EXPECTATION: Expectation<'static> = Expectation {
    typ: "revocation",
    user_id: Some("gateway"),
    version: "revocation-v2",
    audience: "gateway",
    max_lifetime_seconds: RESPONSE_TTL_SECONDS,
    nonce_allowed: false,
    trust: TrustScope::ChainAllowed,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedRequest {
    Since,
    Cursor(String),
}

#[derive(Debug)]
pub enum FeedResponse {
    Page(FeedPage),
    AnchorPending,
    CursorRejected,
    Deferred(Duration),
    Failed,
}

pub struct FeedClient {
    url: String,
    service_token: SecretString,
    http: reqwest::Client,
    anchor: ConsoleAnchor,
}

#[must_use]
pub fn since_value(now_seconds: u64) -> String {
    let since = i64::try_from(now_seconds)
        .unwrap_or(i64::MAX)
        .saturating_sub(RETENTION_SECONDS);
    chrono::DateTime::from_timestamp(since, 0)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

fn expected_position(request: &FeedRequest, now_seconds: u64) -> FeedPosition {
    match request {
        FeedRequest::Since => FeedPosition::Since {
            value: since_value(now_seconds),
        },
        FeedRequest::Cursor(cursor) => FeedPosition::Cursor {
            value: cursor.clone(),
        },
    }
}

fn query(position: &FeedPosition) -> Vec<(&'static str, String)> {
    let mut pairs = vec![("limit", PAGE_LIMIT.to_string())];
    match position {
        FeedPosition::Since { value } => pairs.push(("since", value.clone())),
        FeedPosition::Cursor { value } => pairs.push(("cursor", value.clone())),
        FeedPosition::Start {} => {}
    }
    pairs
}

fn refused(
    request: &FeedRequest,
    status: StatusCode,
    retry_after: Option<Duration>,
) -> FeedResponse {
    if let Some(wait) = retry_after
        && matches!(
            status,
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
        )
    {
        tracing::warn!(
            event = "revocation_feed",
            status = status.as_u16(),
            retry_after_seconds = wait.as_secs(),
            "the admin console asked the revocation feed to wait"
        );
        return FeedResponse::Deferred(wait);
    }
    match (request, status) {
        (FeedRequest::Cursor(_), StatusCode::BAD_REQUEST) => FeedResponse::CursorRejected,
        _ => {
            tracing::warn!(
                event = "revocation_feed",
                status = status.as_u16(),
                "the admin console refused the revocation feed request"
            );
            FeedResponse::Failed
        }
    }
}

impl FeedClient {
    pub fn new(
        admin_console_url: &str,
        service_token: SecretString,
        anchor: ConsoleAnchor,
    ) -> Result<Self, reqwest::Error> {
        let http = crate::outbound::client_builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            url: format!("{}{FEED_PATH}", admin_console_url.trim_end_matches('/')),
            service_token,
            http,
            anchor,
        })
    }

    fn verified(
        &self,
        body: &[u8],
        signature: Option<&str>,
        position: &FeedPosition,
        now_seconds: u64,
    ) -> FeedResponse {
        let Some(snapshot) = self.anchor.snapshot() else {
            return FeedResponse::AnchorPending;
        };
        let Ok(raw) = std::str::from_utf8(body) else {
            return FeedResponse::Failed;
        };
        if let Err(failure) =
            verify_signed(signature, raw, &snapshot.anchor, &EXPECTATION, now_seconds)
        {
            tracing::error!(
                event = "revocation_feed",
                %failure,
                "the revocation feed signature could not be verified"
            );
            return FeedResponse::Failed;
        }
        match parse_feed(body) {
            Some(page) if page.position.as_ref() == Some(position) => FeedResponse::Page(page),
            Some(_) => {
                tracing::warn!(
                    event = "revocation_feed",
                    "the signed revocation feed page answers a different request position"
                );
                FeedResponse::Failed
            }
            None => {
                tracing::warn!(
                    event = "revocation_feed",
                    "the revocation feed does not match the contract"
                );
                FeedResponse::Failed
            }
        }
    }

    pub async fn fetch(&self, request: &FeedRequest, now_seconds: u64) -> FeedResponse {
        if self.anchor.snapshot().is_none() {
            return FeedResponse::AnchorPending;
        }
        let position = expected_position(request, now_seconds);
        let builder = crate::request_correlation::house(crate::gateway_identity::identify(
            self.http.get(&self.url),
        ))
        .query(&query(&position))
        .header(
            "authorization",
            format!("Bearer {}", self.service_token.expose_secret()),
        );
        match fetch_bounded(builder, MAX_FEED_BYTES).await {
            Fetched::Body { body, signature } => {
                self.verified(&body, signature.as_deref(), &position, now_seconds)
            }
            Fetched::Status {
                status,
                retry_after,
            } => refused(request, status, retry_after),
            Fetched::Failed => FeedResponse::Failed,
        }
    }
}
