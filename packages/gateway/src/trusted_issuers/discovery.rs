use serde::Deserialize;

use super::error::TrustSyncError;
use super::fetch::{MAX_IDENTITY_DOCUMENT_BYTES, bounded_body};

const WELL_KNOWN_PATH: &str = "/.well-known/openid-configuration";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedDiscovery {
    pub issuer: String,
    pub jwks_uri: String,
}

#[derive(Deserialize)]
struct DiscoveryDocument {
    issuer: String,
    jwks_uri: String,
}

fn rejected(reason: &str) -> TrustSyncError {
    TrustSyncError::Discovery(reason.to_string())
}

fn transport_allowed(url: &url::Url) -> bool {
    url.scheme() == "https" || (cfg!(debug_assertions) && url.scheme() == "http")
}

pub async fn resolve(
    http: &reqwest::Client,
    discovery_url: &str,
) -> Result<ResolvedDiscovery, TrustSyncError> {
    let body = bounded_body(http, discovery_url, MAX_IDENTITY_DOCUMENT_BYTES)
        .await
        .map_err(|unavailable| {
            unavailable.retry_after.map_or_else(
                || rejected("discovery document could not be fetched"),
                TrustSyncError::RetryAfter,
            )
        })?;
    let document: DiscoveryDocument =
        serde_json::from_slice(&body).map_err(|_| rejected("discovery document is malformed"))?;
    if document.issuer.contains('{') {
        return Err(rejected("issuer is a multi-tenant template"));
    }
    let expected = format!("{}{WELL_KNOWN_PATH}", document.issuer.trim_end_matches('/'));
    if expected != discovery_url {
        return Err(rejected("issuer does not match the discovery URL"));
    }
    let jwks_uri =
        url::Url::parse(&document.jwks_uri).map_err(|_| rejected("jwks_uri is not a URL"))?;
    if !transport_allowed(&jwks_uri) {
        return Err(rejected("jwks_uri must use https"));
    }
    Ok(ResolvedDiscovery {
        issuer: document.issuer,
        jwks_uri: document.jwks_uri,
    })
}
