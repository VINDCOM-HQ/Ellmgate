use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;

use crate::remote::{MAX_REMOTE_BYTES, read_capped, remote_client, secure_remote_url_for};
use crate::{
    OidcTokens, SignInChecks, TOKEN_TIMEOUT, TokenError, current_epoch_secs, discovery,
    expectations_for, generate_pkce_challenge, parse_token_reply, post_form,
    verify_id_token_claims,
};

pub const CHALLENGE_PATH: &str = "/api/oidc/authorize-challenge";
pub const PASSWORD_CHANGE_REQUIRED: &str = "password_change_required";
pub const TEMPORARY_PASSWORD_EXPIRED: &str = "temporary_password_expired";
pub const MAX_RETRY_AFTER_SECS: u64 = 3600;
const DEFAULT_RETRY_AFTER_SECS: u64 = 60;
const MAX_DESCRIPTION_CHARS: usize = 512;
const MAX_AUTH_SESSION_LEN: usize = 128;
const MIN_AUTH_SESSION_LEN: usize = 43;
const MAX_CODE_LEN: usize = 512;
const MAX_ERROR_LEN: usize = 64;
const VERIFIER_BYTES: usize = 64;
const FALLBACK_PASSWORD_MESSAGE: &str = "Choose a different password.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalIssuer {
    pub issuer: String,
    pub token_endpoint: String,
    pub challenge_endpoint: String,
}

pub enum ChallengeStep<'a> {
    Password {
        username: &'a str,
        password: &'a str,
    },
    PasswordChange {
        auth_session: &'a str,
        new_password: &'a str,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub enum ChallengeReply {
    Code(String),
    PasswordChangeRequired {
        auth_session: String,
    },
    InvalidNewPassword {
        auth_session: String,
        message: String,
    },
    InvalidCredentials,
    TemporaryPasswordExpired,
    SessionExpired,
    RateLimited {
        retry_after_secs: u64,
    },
    NotAvailable,
    Refused(String),
}

impl std::fmt::Debug for ChallengeReply {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Code(_) => formatter.write_str("Code(..)"),
            Self::PasswordChangeRequired { .. } => {
                formatter.write_str("PasswordChangeRequired(..)")
            }
            Self::InvalidNewPassword { message, .. } => {
                write!(formatter, "InvalidNewPassword({message:?})")
            }
            Self::InvalidCredentials => formatter.write_str("InvalidCredentials"),
            Self::TemporaryPasswordExpired => formatter.write_str("TemporaryPasswordExpired"),
            Self::SessionExpired => formatter.write_str("SessionExpired"),
            Self::RateLimited { retry_after_secs } => {
                write!(formatter, "RateLimited({retry_after_secs})")
            }
            Self::NotAvailable => formatter.write_str("NotAvailable"),
            Self::Refused(error) => write!(formatter, "Refused({error:?})"),
        }
    }
}

pub enum ChallengeOutcome {
    SignedIn(OidcTokens),
    PasswordChangeRequired {
        auth_session: String,
    },
    InvalidNewPassword {
        auth_session: String,
        message: String,
    },
    InvalidCredentials,
    TemporaryPasswordExpired,
    SessionExpired,
    RateLimited {
        retry_after_secs: u64,
    },
    NotAvailable,
    Refused(String),
}

pub struct ChallengeRequest<'a> {
    pub issuer: &'a LocalIssuer,
    pub client_id: &'a str,
    pub scopes: &'a [String],
}

#[derive(Deserialize)]
struct SuccessDocument {
    authorization_code: String,
}

#[derive(Deserialize)]
struct ErrorDocument {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
    #[serde(default)]
    auth_session: Option<String>,
}

fn invalid_discovery() -> String {
    String::from("The sign-in server's reply is not valid")
}

fn same_origin(endpoint: &str, issuer: &reqwest::Url, allow_loopback_http: bool) -> bool {
    secure_remote_url_for(endpoint, allow_loopback_http)
        .is_ok_and(|url| url.origin() == issuer.origin())
}

pub fn local_issuer_from(
    issuer: &str,
    found: &discovery::Discovery,
    allow_loopback_http: bool,
) -> Result<LocalIssuer, String> {
    let trimmed = issuer.trim().trim_end_matches('/');
    let issuer_url = secure_remote_url_for(trimmed, allow_loopback_http)?;
    let advertised = found
        .issuer
        .as_deref()
        .map(|value| value.trim_end_matches('/'));
    if advertised != Some(trimmed) {
        return Err(invalid_discovery());
    }
    let challenge = found
        .authorization_challenge_endpoint
        .as_deref()
        .ok_or_else(invalid_discovery)?;
    if !same_origin(challenge, &issuer_url, allow_loopback_http)
        || !same_origin(&found.token_endpoint, &issuer_url, allow_loopback_http)
    {
        return Err(invalid_discovery());
    }
    Ok(LocalIssuer {
        issuer: trimmed.to_string(),
        token_endpoint: found.token_endpoint.clone(),
        challenge_endpoint: challenge.to_string(),
    })
}

pub async fn discover_local_issuer(issuer: &str) -> Result<LocalIssuer, String> {
    let found = discovery::discover(issuer).await?;
    local_issuer_from(issuer, &found, crate::remote::development_transport())
}

fn valid_auth_session(value: &str) -> bool {
    (MIN_AUTH_SESSION_LEN..=MAX_AUTH_SESSION_LEN).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn valid_error(value: &str) -> bool {
    (1..=MAX_ERROR_LEN).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
}

pub fn safe_message(description: Option<&str>) -> String {
    let cleaned: String = description
        .unwrap_or_default()
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(MAX_DESCRIPTION_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        String::from(FALLBACK_PASSWORD_MESSAGE)
    } else {
        trimmed.to_string()
    }
}

pub fn retry_after_secs(header: Option<&str>) -> u64 {
    header
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value >= 1)
        .map_or(DEFAULT_RETRY_AFTER_SECS, |value| {
            value.min(MAX_RETRY_AFTER_SECS)
        })
}

fn session_of(document: &ErrorDocument) -> Option<String> {
    document
        .auth_session
        .as_deref()
        .filter(|session| valid_auth_session(session))
        .map(str::to_string)
}

fn from_error(document: ErrorDocument) -> ChallengeReply {
    if !valid_error(&document.error) {
        return ChallengeReply::Refused(String::from("invalid_reply"));
    }
    let description = document.error_description.as_deref();
    match (document.error.as_str(), session_of(&document)) {
        ("insufficient_authorization", Some(auth_session))
            if description == Some(PASSWORD_CHANGE_REQUIRED) =>
        {
            ChallengeReply::PasswordChangeRequired { auth_session }
        }
        ("invalid_new_password", Some(auth_session)) => ChallengeReply::InvalidNewPassword {
            auth_session,
            message: safe_message(description),
        },
        ("access_denied", _) if description == Some(TEMPORARY_PASSWORD_EXPIRED) => {
            ChallengeReply::TemporaryPasswordExpired
        }
        ("access_denied", _) => ChallengeReply::InvalidCredentials,
        ("invalid_session", _) => ChallengeReply::SessionExpired,
        (error, _) => ChallengeReply::Refused(error.to_string()),
    }
}

pub fn classify_challenge(status: u16, retry_after: Option<&str>, body: &str) -> ChallengeReply {
    match status {
        429 => ChallengeReply::RateLimited {
            retry_after_secs: retry_after_secs(retry_after),
        },
        404 => ChallengeReply::NotAvailable,
        200 => match serde_json::from_str::<SuccessDocument>(body) {
            Ok(document)
                if !document.authorization_code.is_empty()
                    && document.authorization_code.len() <= MAX_CODE_LEN =>
            {
                ChallengeReply::Code(document.authorization_code)
            }
            _ => ChallengeReply::Refused(String::from("invalid_reply")),
        },
        _ => serde_json::from_str::<ErrorDocument>(body).map_or_else(
            |_| ChallengeReply::Refused(String::from("invalid_reply")),
            from_error,
        ),
    }
}

pub fn generate_verifier() -> Result<String, String> {
    let mut bytes = [0_u8; VERIFIER_BYTES];
    getrandom::fill(&mut bytes).map_err(|_| String::from("Secure randomness is unavailable"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn challenge_form<'a>(
    request: &'a ChallengeRequest<'a>,
    scope: &'a str,
    code_challenge: &'a str,
    step: &'a ChallengeStep<'a>,
) -> Vec<(&'a str, &'a str)> {
    let base = [
        ("client_id", request.client_id),
        ("response_type", "code"),
        ("scope", scope),
        ("code_challenge", code_challenge),
        ("code_challenge_method", "S256"),
    ];
    let step_fields = match step {
        ChallengeStep::Password { username, password } => {
            [("username", *username), ("password", *password)]
        }
        ChallengeStep::PasswordChange {
            auth_session,
            new_password,
        } => [
            ("auth_session", *auth_session),
            ("new_password", *new_password),
        ],
    };
    base.into_iter().chain(step_fields).collect()
}

async fn post_challenge(
    endpoint: &str,
    form: &[(&str, &str)],
) -> Result<ChallengeReply, TokenError> {
    let url = secure_remote_url_for(endpoint, crate::remote::development_transport())
        .map_err(|_| TokenError::NotSent)?;
    let response = remote_client(TOKEN_TIMEOUT)
        .map_err(|_| TokenError::NotSent)?
        .post(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .await
        .map_err(|error| crate::token_error::send_failure(&error))?;
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = read_capped(response, MAX_REMOTE_BYTES)
        .await
        .map_err(|_| TokenError::Indeterminate)?;
    Ok(classify_challenge(status, retry_after.as_deref(), &body))
}

async fn exchange(
    request: &ChallengeRequest<'_>,
    code: &str,
    verifier: &str,
    checks: SignInChecks<'_>,
) -> Result<OidcTokens, TokenError> {
    let form = [
        ("client_id", request.client_id),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("code_verifier", verifier),
    ];
    let reply = parse_token_reply(&post_form(&request.issuer.token_endpoint, &form).await?)?;
    let expected = expectations_for(
        Some(request.issuer.issuer.as_str()),
        request.client_id,
        checks,
        current_epoch_secs(),
    )
    .map_err(TokenError::IdToken)?;
    verify_id_token_claims(reply.id_token(), &expected).map_err(TokenError::IdToken)?;
    Ok(reply.into_tokens())
}

fn outcome_of(reply: ChallengeReply) -> ChallengeOutcome {
    match reply {
        ChallengeReply::Code(_) => ChallengeOutcome::Refused(String::from("invalid_reply")),
        ChallengeReply::PasswordChangeRequired { auth_session } => {
            ChallengeOutcome::PasswordChangeRequired { auth_session }
        }
        ChallengeReply::InvalidNewPassword {
            auth_session,
            message,
        } => ChallengeOutcome::InvalidNewPassword {
            auth_session,
            message,
        },
        ChallengeReply::InvalidCredentials => ChallengeOutcome::InvalidCredentials,
        ChallengeReply::TemporaryPasswordExpired => ChallengeOutcome::TemporaryPasswordExpired,
        ChallengeReply::SessionExpired => ChallengeOutcome::SessionExpired,
        ChallengeReply::RateLimited { retry_after_secs } => {
            ChallengeOutcome::RateLimited { retry_after_secs }
        }
        ChallengeReply::NotAvailable => ChallengeOutcome::NotAvailable,
        ChallengeReply::Refused(error) => ChallengeOutcome::Refused(error),
    }
}

pub async fn sign_in(
    request: &ChallengeRequest<'_>,
    step: &ChallengeStep<'_>,
    checks: SignInChecks<'_>,
) -> Result<ChallengeOutcome, TokenError> {
    let verifier = generate_verifier().map_err(|_| TokenError::NotSent)?;
    let code_challenge = generate_pkce_challenge(&verifier);
    let scope = request.scopes.join(" ");
    let form = challenge_form(request, &scope, &code_challenge, step);
    match post_challenge(&request.issuer.challenge_endpoint, &form).await? {
        ChallengeReply::Code(code) => exchange(request, &code, &verifier, checks)
            .await
            .map(ChallengeOutcome::SignedIn),
        other => Ok(outcome_of(other)),
    }
}

pub fn outcome_message(outcome: &ChallengeOutcome) -> String {
    match outcome {
        ChallengeOutcome::SignedIn(_) => String::from("Signed in."),
        ChallengeOutcome::PasswordChangeRequired { .. } => {
            String::from("Choose a new password to finish signing in.")
        }
        ChallengeOutcome::InvalidNewPassword { message, .. } => message.clone(),
        ChallengeOutcome::InvalidCredentials => String::from("Invalid credentials."),
        ChallengeOutcome::TemporaryPasswordExpired => {
            String::from("Your temporary password has expired. Ask an administrator for a new one.")
        }
        ChallengeOutcome::SessionExpired => {
            String::from("The sign-in took too long. Sign in again.")
        }
        ChallengeOutcome::RateLimited { retry_after_secs } => {
            format!("Too many attempts. Try again in {retry_after_secs} seconds.")
        }
        ChallengeOutcome::NotAvailable => {
            String::from("Signing in with a password is not available on this server.")
        }
        ChallengeOutcome::Refused(_) => String::from("The sign-in server refused this app."),
    }
}

#[cfg(test)]
#[path = "challenge_tests.rs"]
mod tests;
