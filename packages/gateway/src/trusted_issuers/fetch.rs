use std::time::{Duration, SystemTime};

use tracing::warn;

pub(crate) const MAX_IDENTITY_DOCUMENT_BYTES: usize = 256 * 1024;

pub(crate) enum Fetched {
    Body {
        body: Vec<u8>,
        signature: Option<String>,
    },
    Status {
        status: reqwest::StatusCode,
        retry_after: Option<Duration>,
    },
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Unavailable {
    pub(crate) retry_after: Option<Duration>,
}

fn declared_too_large(response: &reqwest::Response, limit: usize) -> bool {
    let limit = u64::try_from(limit).unwrap_or(u64::MAX);
    response
        .content_length()
        .is_some_and(|length| length > limit)
}

async fn read_capped(mut response: reqwest::Response, limit: usize) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= limit => body.extend_from_slice(&chunk),
            Ok(Some(_)) => {
                warn!("identity document exceeds the size limit");
                return None;
            }
            Ok(None) => return Some(body),
            Err(error) => {
                warn!(%error, "identity document read failed");
                return None;
            }
        }
    }
}

pub(crate) async fn fetch_bounded(request: reqwest::RequestBuilder, limit: usize) -> Fetched {
    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            warn!(%error, "identity document fetch failed");
            return Fetched::Failed;
        }
    };
    if !response.status().is_success() {
        return Fetched::Status {
            status: response.status(),
            retry_after: crate::retry_after::from_headers(response.headers(), SystemTime::now()),
        };
    }
    if declared_too_large(&response, limit) {
        warn!("identity document exceeds the size limit");
        return Fetched::Failed;
    }
    let signature = response
        .headers()
        .get(super::signature::SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    read_capped(response, limit)
        .await
        .map_or(Fetched::Failed, |body| Fetched::Body { body, signature })
}

pub(crate) async fn bounded_body(
    http: &reqwest::Client,
    url: &str,
    limit: usize,
) -> Result<Vec<u8>, Unavailable> {
    match fetch_bounded(http.get(url), limit).await {
        Fetched::Body { body, .. } => Ok(body),
        Fetched::Status {
            status,
            retry_after,
        } => {
            warn!(%status, ?retry_after, "identity document fetch was refused");
            Err(Unavailable { retry_after })
        }
        Fetched::Failed => Err(Unavailable { retry_after: None }),
    }
}
