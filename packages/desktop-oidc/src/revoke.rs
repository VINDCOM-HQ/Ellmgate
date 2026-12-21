use std::time::Duration;

use crate::{discovery, remote};

pub const REVOKE_TIMEOUT: Duration = Duration::from_secs(3);

const REFRESH_TOKEN_HINT: &str = "refresh_token";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Revocation {
    Revoked,
    NotOffered,
    Failed,
}

pub struct RevokeRequest<'a> {
    pub discovery_url: &'a str,
    pub client_id: &'a str,
    pub refresh_token: &'a str,
}

pub fn revocation_form<'a>(client_id: &'a str, refresh_token: &'a str) -> [(&'a str, &'a str); 3] {
    [
        ("token", refresh_token),
        ("token_type_hint", REFRESH_TOKEN_HINT),
        ("client_id", client_id),
    ]
}

pub async fn revoke_at(endpoint: &str, client_id: &str, refresh_token: &str) -> Revocation {
    if refresh_token.is_empty() {
        return Revocation::NotOffered;
    }
    let Ok(url) = remote::secure_remote_url(endpoint) else {
        return Revocation::Failed;
    };
    let Ok(client) = remote::remote_client(REVOKE_TIMEOUT) else {
        return Revocation::Failed;
    };
    match client
        .post(url)
        .form(&revocation_form(client_id, refresh_token))
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => Revocation::Revoked,
        Ok(_) | Err(_) => Revocation::Failed,
    }
}

pub async fn revoke_refresh_token(request: &RevokeRequest<'_>) -> Revocation {
    let Ok(found) = discovery::discover(request.discovery_url).await else {
        return Revocation::Failed;
    };
    match found.revocation_endpoint.as_deref() {
        Some(endpoint) => revoke_at(endpoint, request.client_id, request.refresh_token).await,
        None => Revocation::NotOffered,
    }
}

#[cfg(test)]
#[path = "revoke_tests.rs"]
mod tests;
