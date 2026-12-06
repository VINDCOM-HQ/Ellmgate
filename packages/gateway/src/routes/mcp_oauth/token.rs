use std::fmt;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Duration, Utc};
use secrecy::SecretString;
use serde::Deserialize;
use thiserror::Error;
use tracing::warn;
use url::Url;

use crate::http_body_limit::read_body_capped;

use super::client_auth::{authenticate, client_authentication};
use super::discovery::canonical_identifier;
use super::egress::EgressGuard;
use super::vault::REDACTED;

const MAX_TOKEN_RESPONSE_BYTES: usize = 128 * 1024;
const DEAD_GRANT_ERROR_CODES: [&str; 2] = ["invalid_grant", "bad_refresh_token"];
const MAX_LOGGED_ERROR_CODE_BYTES: usize = 64;
const UNRECOGNISED_ERROR_CODE: &str = "unrecognised";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudienceVerdict {
    Bound,
    Unverifiable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum AudienceRefusal {
    #[error("the returned token is audience-bound to a different resource")]
    ForeignAudience,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum TokenRefusal {
    #[error("the token endpoint is not a permitted egress target")]
    EgressRefused,
    #[error("the token endpoint refused the exchange")]
    Refused,
    #[error("the token endpoint rejected the exchange with an oauth error")]
    ProviderRejected,
    #[error("the token endpoint returned an unreadable document")]
    Unreadable,
    #[error("the token endpoint returned no access token")]
    NoAccessToken,
    #[error("the token endpoint echoed a resource indicator for a different resource")]
    ResourceEchoMismatch,
    #[error("the configured client authentication cannot be used")]
    ClientAuthUnusable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresentedGrant {
    Unproven,
    Dead,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefusedExchange {
    pub refusal: TokenRefusal,
    pub presented_grant: PresentedGrant,
}

impl RefusedExchange {
    const fn unproven(refusal: TokenRefusal) -> Self {
        Self {
            refusal,
            presented_grant: PresentedGrant::Unproven,
        }
    }
}

#[must_use]
pub fn presented_grant_of(error_code: &str) -> PresentedGrant {
    let named = error_code.trim();
    if DEAD_GRANT_ERROR_CODES
        .iter()
        .any(|code| named.eq_ignore_ascii_case(code))
    {
        PresentedGrant::Dead
    } else {
        PresentedGrant::Unproven
    }
}

#[derive(Clone)]
pub struct TokenResponse {
    pub access_token: SecretString,
    pub refresh_token: Option<SecretString>,
    pub token_type: String,
    pub scope: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub refresh_expires_at: Option<DateTime<Utc>>,
}

impl fmt::Debug for TokenResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TokenResponse")
            .field("access", &REDACTED)
            .field("refresh", &self.refresh_token.as_ref().map(|_| REDACTED))
            .field("token_type", &self.token_type)
            .field("scope", &self.scope)
            .field("expires_at", &self.expires_at)
            .field("refresh_expires_at", &self.refresh_expires_at)
            .finish()
    }
}

#[derive(Deserialize)]
struct WireTokenResponse {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    refresh_token_expires_in: Option<i64>,
    #[serde(default)]
    resource: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

fn present(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

pub(super) fn loggable_error_code(raw: &str) -> &str {
    let trimmed = raw.trim();
    let publishable = !trimmed.is_empty()
        && trimmed.len() <= MAX_LOGGED_ERROR_CODE_BYTES
        && trimmed
            .chars()
            .all(|glyph| glyph.is_ascii_alphanumeric() || glyph == '_' || glyph == '-');
    if publishable {
        trimmed
    } else {
        UNRECOGNISED_ERROR_CODE
    }
}

fn form_encoded_error_code(bytes: &[u8]) -> Option<String> {
    url::form_urlencoded::parse(bytes)
        .find(|(key, _)| key == "error")
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn warn_provider_rejection(error_code: &str) {
    warn!(
        event = "mcp_oauth_token_endpoint_error",
        provider_error = loggable_error_code(error_code),
        "mcp oauth token endpoint rejected the exchange"
    );
}

#[must_use]
pub fn authorization_code_request_form(
    code: &str,
    verifier: &str,
    redirect_uri: &str,
    resource: &str,
) -> Vec<(String, String)> {
    vec![
        ("grant_type".to_string(), "authorization_code".to_string()),
        ("code".to_string(), code.to_string()),
        ("code_verifier".to_string(), verifier.to_string()),
        ("redirect_uri".to_string(), redirect_uri.to_string()),
        ("resource".to_string(), resource.to_string()),
    ]
}

#[must_use]
pub fn refresh_request_form(
    refresh_token: &str,
    resource: &str,
    scopes: &[String],
) -> Vec<(String, String)> {
    let scope = (!scopes.is_empty()).then(|| ("scope".to_string(), scopes.join(" ")));
    vec![
        ("grant_type".to_string(), "refresh_token".to_string()),
        ("refresh_token".to_string(), refresh_token.to_string()),
        ("resource".to_string(), resource.to_string()),
    ]
    .into_iter()
    .chain(scope)
    .collect()
}

pub fn validate_token_audience(
    access_token: &str,
    resource: &str,
) -> Result<AudienceVerdict, AudienceRefusal> {
    let Some(expected) = canonical_identifier(resource) else {
        return Ok(AudienceVerdict::Unverifiable);
    };
    let Some(expected_origin) = Url::parse(resource.trim())
        .ok()
        .map(|url| url.origin().ascii_serialization())
        .filter(|origin| origin != "null")
    else {
        return Ok(AudienceVerdict::Unverifiable);
    };

    let Some(audience) = jwt_claims(access_token).and_then(|claims| claims.aud) else {
        return Ok(AudienceVerdict::Unverifiable);
    };

    let candidates: Vec<String> = match audience {
        AudienceClaim::One(single) => vec![single],
        AudienceClaim::Many(entries) => entries,
    };
    if candidates.is_empty() {
        return Ok(AudienceVerdict::Unverifiable);
    }

    let matches = candidates.iter().any(|candidate| {
        canonical_identifier(candidate)
            .is_some_and(|canonical| canonical == expected || canonical == expected_origin)
    });

    if matches {
        Ok(AudienceVerdict::Bound)
    } else {
        warn!("returned token is audience-bound to a different resource");
        Err(AudienceRefusal::ForeignAudience)
    }
}

#[derive(Deserialize)]
struct JwtHeader {}

#[derive(Deserialize)]
#[serde(untagged)]
enum AudienceClaim {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct AudienceClaims {
    #[serde(default)]
    aud: Option<AudienceClaim>,
}

fn jwt_claims(token: &str) -> Option<AudienceClaims> {
    let mut parts = token.split('.');
    let header = parts.next()?;
    let payload = parts.next()?;
    parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    serde_json::from_slice::<JwtHeader>(&URL_SAFE_NO_PAD.decode(header).ok()?).ok()?;
    serde_json::from_slice::<AudienceClaims>(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()
}

pub struct TokenExchange<'a> {
    pub token_endpoint: &'a str,
    pub form: Vec<(String, String)>,
    pub client_id: &'a str,
    pub client_secret: Option<&'a SecretString>,
    pub token_endpoint_auth_method: &'a str,
    pub resource: &'a str,
}

pub async fn exchange(
    http: &reqwest::Client,
    egress: &EgressGuard,
    request: TokenExchange<'_>,
) -> Result<TokenResponse, TokenRefusal> {
    exchange_reporting_grant(http, egress, request)
        .await
        .map_err(|refused| refused.refusal)
}

pub async fn exchange_reporting_grant(
    http: &reqwest::Client,
    egress: &EgressGuard,
    request: TokenExchange<'_>,
) -> Result<TokenResponse, RefusedExchange> {
    let url = Url::parse(request.token_endpoint)
        .map_err(|_| RefusedExchange::unproven(TokenRefusal::EgressRefused))?;

    let authentication =
        client_authentication(request.token_endpoint_auth_method, request.client_secret)
            .map_err(|_| RefusedExchange::unproven(TokenRefusal::ClientAuthUnusable))?;
    let builder = authenticate(
        http.post(url)
            .header(reqwest::header::ACCEPT, "application/json"),
        request.form,
        request.client_id,
        &authentication,
    )
    .map_err(|_| RefusedExchange::unproven(TokenRefusal::ClientAuthUnusable))?;

    let response = egress.send(builder).await.map_err(|error| match error {
        super::egress::EgressSendError::Refused(_) => {
            RefusedExchange::unproven(TokenRefusal::EgressRefused)
        }
        super::egress::EgressSendError::Transport => {
            RefusedExchange::unproven(TokenRefusal::Refused)
        }
    })?;
    let status = response.status();
    let bytes = read_body_capped(response, MAX_TOKEN_RESPONSE_BYTES)
        .await
        .map_err(|_| RefusedExchange::unproven(TokenRefusal::Unreadable))?;
    let document = serde_json::from_slice::<WireTokenResponse>(&bytes).ok();
    let error_code = match document.as_ref() {
        Some(parsed) => present(&parsed.error).map(str::to_string),
        None => form_encoded_error_code(&bytes),
    };
    if let Some(error_code) = error_code {
        warn_provider_rejection(&error_code);
        return Err(RefusedExchange {
            refusal: TokenRefusal::ProviderRejected,
            presented_grant: presented_grant_of(&error_code),
        });
    }

    if !status.is_success() {
        warn!(%status, "mcp oauth token exchange rejected");
        return Err(RefusedExchange::unproven(TokenRefusal::Refused));
    }

    let wire = document.ok_or(RefusedExchange::unproven(TokenRefusal::Unreadable))?;

    if let Some(echo) = wire.resource.as_deref() {
        let expected = canonical_identifier(request.resource);
        if canonical_identifier(echo) != expected {
            return Err(RefusedExchange::unproven(
                TokenRefusal::ResourceEchoMismatch,
            ));
        }
    }

    let access = wire
        .access_token
        .filter(|value| !value.trim().is_empty())
        .ok_or(RefusedExchange::unproven(TokenRefusal::NoAccessToken))?;

    Ok(TokenResponse {
        access_token: SecretString::from(access),
        refresh_token: wire
            .refresh_token
            .filter(|value| !value.trim().is_empty())
            .map(SecretString::from),
        token_type: wire
            .token_type
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "Bearer".to_string()),
        scope: wire.scope.filter(|value| !value.trim().is_empty()),
        expires_at: wire
            .expires_in
            .filter(|seconds| *seconds > 0)
            .map(|seconds| Utc::now() + Duration::seconds(seconds)),
        refresh_expires_at: wire
            .refresh_token_expires_in
            .filter(|seconds| *seconds > 0)
            .map(|seconds| Utc::now() + Duration::seconds(seconds)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn jwt(claims: Value) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap());
        format!("{header}.{payload}.c2ln")
    }

    #[test]
    fn an_audience_naming_the_resource_origin_is_accepted() {
        let token = jwt(json!({ "aud": "https://mcp.asana.com" }));
        assert_eq!(
            validate_token_audience(&token, "https://mcp.asana.com/sse"),
            Ok(AudienceVerdict::Bound)
        );
    }

    #[test]
    fn a_sibling_path_on_a_foreign_origin_is_not_a_match() {
        let token = jwt(json!({ "aud": "https://mcp.asana.com.evil.test/sse" }));
        assert_eq!(
            validate_token_audience(&token, "https://mcp.asana.com/sse"),
            Err(AudienceRefusal::ForeignAudience)
        );
    }

    #[test]
    fn a_non_string_audience_is_unverifiable_not_bound() {
        let token = jwt(json!({ "aud": 42 }));
        assert_eq!(
            validate_token_audience(&token, "https://mcp.asana.com/sse"),
            Ok(AudienceVerdict::Unverifiable)
        );
    }

    #[test]
    fn an_empty_audience_array_is_unverifiable_not_bound() {
        let token = jwt(json!({ "aud": [] }));
        assert_eq!(
            validate_token_audience(&token, "https://mcp.asana.com/sse"),
            Ok(AudienceVerdict::Unverifiable)
        );
    }

    #[test]
    fn a_four_segment_token_is_not_treated_as_a_jwt() {
        assert_eq!(
            validate_token_audience("a.b.c.d", "https://mcp.asana.com/sse"),
            Ok(AudienceVerdict::Unverifiable)
        );
    }

    #[test]
    fn the_token_response_debug_output_is_redacted() {
        let response = TokenResponse {
            access_token: SecretString::from("at-value".to_string()),
            refresh_token: Some(SecretString::from("rt-value".to_string())),
            token_type: "Bearer".to_string(),
            scope: None,
            expires_at: None,
            refresh_expires_at: None,
        };
        let rendered = format!("{response:?}");
        assert!(!rendered.contains("at-value"));
        assert!(!rendered.contains("rt-value"));
    }

    #[test]
    fn a_hostile_error_code_is_never_logged_verbatim() {
        for hostile in [
            "invalid_grant\r\nWARN forged log line",
            "invalid grant",
            "invalid_grant<script>",
            "\u{0000}",
            "   ",
            &"a".repeat(65),
        ] {
            assert_eq!(
                loggable_error_code(hostile),
                UNRECOGNISED_ERROR_CODE,
                "{hostile:?} must not reach the log verbatim"
            );
        }
    }

    #[test]
    fn only_an_exactly_named_error_code_declares_the_presented_grant_dead() {
        for dead in [
            "invalid_grant",
            "bad_refresh_token",
            "  invalid_grant  ",
            "INVALID_GRANT",
        ] {
            assert_eq!(
                presented_grant_of(dead),
                PresentedGrant::Dead,
                "{dead:?} names the presented grant itself as dead"
            );
        }
        for unproven in [
            "invalid_grantx",
            "bad_refresh_token_but_retryable",
            "invalid_grant\r\nWARN forged",
            "not_invalid_grant",
            "invalid_client",
            "temporarily_unavailable",
            "",
        ] {
            assert_eq!(
                presented_grant_of(unproven),
                PresentedGrant::Unproven,
                "{unproven:?} must never be the code that destroys stored credential material"
            );
        }
    }

    #[test]
    fn a_well_formed_error_code_survives_sanitisation() {
        assert_eq!(
            loggable_error_code("  incorrect_client_credentials  "),
            "incorrect_client_credentials"
        );
        assert_eq!(loggable_error_code("invalid-grant"), "invalid-grant");
    }

    #[test]
    fn a_form_encoded_body_yields_only_its_error_code() {
        assert_eq!(
            form_encoded_error_code(
                b"error=incorrect_client_credentials&error_description=secret+detail"
            )
            .as_deref(),
            Some("incorrect_client_credentials")
        );
        assert_eq!(
            form_encoded_error_code(b"access_token=gho_value&token_type=bearer"),
            None
        );
    }

    #[test]
    fn the_authorization_code_form_never_omits_the_resource_indicator() {
        let form = authorization_code_request_form(
            "c",
            "v",
            "https://gw.example.com/mcp/oauth/callback",
            "https://mcp.example.com/mcp",
        );
        assert_eq!(
            form.iter()
                .find(|(key, _)| key == "resource")
                .map(|(_, value)| value.as_str()),
            Some("https://mcp.example.com/mcp")
        );
    }
}
