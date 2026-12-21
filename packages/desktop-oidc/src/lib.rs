pub mod challenge;
pub mod device;
pub mod discovery;
pub mod id_token;
pub mod loopback;
pub mod refresh;
pub mod refusal;
pub mod remote;
pub mod revoke;
pub mod token_error;
pub mod token_exchange;

pub use id_token::{
    IdTokenExpectations, SignInChecks, authenticated_at, expectations_for, verify_id_token_claims,
    verify_id_token_nonce,
};
pub use token_error::TokenError;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone)]
pub struct OidcTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub expires_at: u64,
}

pub trait BearerTokens {
    fn access_token(&self) -> &str;
    fn id_token(&self) -> Option<&str>;
}

impl BearerTokens for OidcTokens {
    fn access_token(&self) -> &str {
        &self.access_token
    }

    fn id_token(&self) -> Option<&str> {
        self.id_token.as_deref()
    }
}

pub fn bearer_for<T: BearerTokens + ?Sized>(tokens: &T) -> &str {
    tokens.access_token()
}

pub const DEFAULT_EXPIRES_IN_SECS: u64 = 3600;
const BEARER_TOKEN_TYPE: &str = "Bearer";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderMetadata {
    pub authorization_endpoint: String,
    pub claims_parameter_supported: bool,
    pub prompt_values_supported: Option<Vec<String>>,
}

impl ProviderMetadata {
    fn fresh_prompt(&self) -> &'static str {
        match &self.prompt_values_supported {
            Some(values) if !values.iter().any(|value| value == "login") => "select_account",
            _ => "login",
        }
    }
}

pub const AUTH_TIME_CLAIMS_REQUEST: &str = r#"{"id_token":{"auth_time":{"essential":true}}}"#;

#[derive(Deserialize)]
pub struct TokenResponse {
    access_token: String,
    token_type: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

pub fn generate_pkce_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let hash = hasher.finalize();
    URL_SAFE_NO_PAD.encode(hash)
}

pub const DEFAULT_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignIn<'a> {
    Standard { prompt: Option<&'a str> },
    Fresh,
}

#[derive(Clone, Copy, Debug)]
pub struct AuthorizationParams<'a> {
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub scopes: &'a [String],
    pub verifier: &'a str,
    pub state: &'a str,
    pub nonce: &'a str,
    pub sign_in: SignIn<'a>,
}

pub fn authorization_url(
    provider: &ProviderMetadata,
    params: &AuthorizationParams<'_>,
) -> Result<String, String> {
    let challenge = generate_pkce_challenge(params.verifier);
    let scope = params.scopes.join(" ");
    let max_age = DEFAULT_MAX_AGE_SECS.to_string();
    let freshness: Vec<(&str, &str)> = match params.sign_in {
        SignIn::Fresh => vec![("prompt", provider.fresh_prompt()), ("max_age", "0")],
        SignIn::Standard { prompt } => prompt
            .map(|prompt| ("prompt", prompt))
            .into_iter()
            .chain(std::iter::once(("max_age", max_age.as_str())))
            .collect(),
    };
    let pairs = [
        ("client_id", params.client_id),
        ("response_type", "code"),
        ("redirect_uri", params.redirect_uri),
        ("scope", scope.as_str()),
        ("state", params.state),
        ("nonce", params.nonce),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
        ("response_mode", "query"),
    ]
    .into_iter()
    .chain(freshness)
    .chain(
        provider
            .claims_parameter_supported
            .then_some(("claims", AUTH_TIME_CLAIMS_REQUEST)),
    );
    reqwest::Url::parse_with_params(&provider.authorization_endpoint, pairs)
        .map(String::from)
        .map_err(|_| {
            String::from("The identity provider's authorization endpoint is not a valid URL")
        })
}

pub async fn build_auth_url(
    discovery_url: &str,
    params: &AuthorizationParams<'_>,
) -> Result<String, String> {
    let found = discovery::discover(discovery_url).await?;
    authorization_url(&found.provider, params)
}

pub const TOKEN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

pub fn parse_token_reply(body: &str) -> Result<TokenResponse, TokenError> {
    let reply: TokenResponse =
        serde_json::from_str(body).map_err(|_| TokenError::InvalidResponse)?;
    if reply.access_token.is_empty() {
        return Err(TokenError::InvalidResponse);
    }
    if !reply.token_type.eq_ignore_ascii_case(BEARER_TOKEN_TYPE) {
        return Err(TokenError::WrongTokenType);
    }
    Ok(reply)
}

pub(crate) async fn post_token_form(
    token_endpoint: &str,
    form: &[(&str, &str)],
) -> Result<TokenResponse, TokenError> {
    parse_token_reply(&post_form(token_endpoint, form).await?)
}

pub(crate) async fn post_form(
    token_endpoint: &str,
    form: &[(&str, &str)],
) -> Result<String, TokenError> {
    let url = remote::secure_remote_url(token_endpoint).map_err(|_| TokenError::NotSent)?;
    let response = remote::remote_client(TOKEN_TIMEOUT)
        .map_err(|_| TokenError::NotSent)?
        .post(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .await
        .map_err(|error| token_error::send_failure(&error))?;
    let status = response.status();
    let body = remote::read_capped(response, remote::MAX_REMOTE_BYTES)
        .await
        .map_err(|_| TokenError::Indeterminate)?;
    if !status.is_success() {
        return Err(TokenError::Rejected(refusal::Rejection::from_reply(
            status.as_u16(),
            &body,
        )));
    }
    Ok(body)
}

pub async fn exchange_code(
    discovery_url: &str,
    params: &AuthorizationParams<'_>,
    code: &str,
    checks: SignInChecks<'_>,
) -> Result<OidcTokens, TokenError> {
    let found = discovery::discover(discovery_url)
        .await
        .map_err(|_| TokenError::NotSent)?;
    let scope = params.scopes.join(" ");
    let form = [
        ("client_id", params.client_id),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", params.redirect_uri),
        ("code_verifier", params.verifier),
        ("scope", scope.as_str()),
    ];
    let token_response = post_token_form(&found.token_endpoint, &form).await?;
    verify_id_token_nonce(token_response.id_token(), params.nonce).map_err(TokenError::IdToken)?;
    let expected = expectations_for(
        found.issuer.as_deref(),
        params.client_id,
        checks,
        current_epoch_secs(),
    )
    .map_err(TokenError::IdToken)?;
    verify_id_token_claims(token_response.id_token(), &expected).map_err(TokenError::IdToken)?;
    Ok(token_response.into_tokens())
}

fn expiry_from(expires_in: Option<u64>) -> u64 {
    current_epoch_secs().saturating_add(expires_in.unwrap_or(DEFAULT_EXPIRES_IN_SECS))
}

impl TokenResponse {
    pub fn into_tokens(self) -> OidcTokens {
        OidcTokens {
            access_token: self.access_token,
            refresh_token: self.refresh_token,
            id_token: self.id_token,
            expires_at: expiry_from(self.expires_in),
        }
    }

    pub fn id_token(&self) -> Option<&str> {
        self.id_token.as_deref()
    }
}

pub(crate) fn token_set_from_refresh(
    resp: TokenResponse,
    prev_refresh_token: &str,
    prev_id_token: Option<&str>,
) -> OidcTokens {
    let expires_at = expiry_from(resp.expires_in);
    OidcTokens {
        access_token: resp.access_token,
        refresh_token: resp
            .refresh_token
            .or_else(|| Some(prev_refresh_token.to_string())),
        id_token: resp
            .id_token
            .or_else(|| prev_id_token.map(|s| s.to_string())),
        expires_at,
    }
}

pub fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[cfg(test)]
#[path = "exchange_tests.rs"]
mod exchange_tests;

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
