use serde::Deserialize;

use crate::{OidcTokens, TokenError, current_epoch_secs, post_form};

pub const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:token-exchange";
pub const ID_TOKEN_TYPE: &str = "urn:ietf:params:oauth:token-type:id_token";
pub const ACCESS_TOKEN_TYPE: &str = "urn:ietf:params:oauth:token-type:access_token";
const BEARER_TOKEN_TYPE: &str = "Bearer";

#[derive(Deserialize)]
struct ExchangeReply {
    access_token: String,
    issued_token_type: String,
    token_type: String,
    expires_in: u64,
}

pub struct ExchangeRequest<'a> {
    pub token_endpoint: &'a str,
    pub client_id: &'a str,
}

fn parse_reply(body: &str) -> Result<ExchangeReply, TokenError> {
    let reply: ExchangeReply =
        serde_json::from_str(body).map_err(|_| TokenError::InvalidResponse)?;
    if reply.access_token.is_empty()
        || reply.issued_token_type != ACCESS_TOKEN_TYPE
        || reply.expires_in == 0
    {
        return Err(TokenError::InvalidResponse);
    }
    if !reply.token_type.eq_ignore_ascii_case(BEARER_TOKEN_TYPE) {
        return Err(TokenError::WrongTokenType);
    }
    Ok(reply)
}

pub async fn exchange_for_api_token(
    request: &ExchangeRequest<'_>,
    tokens: OidcTokens,
) -> Result<OidcTokens, TokenError> {
    let subject = tokens
        .id_token
        .as_deref()
        .filter(|token| !token.is_empty())
        .ok_or(TokenError::InvalidResponse)?;
    let form = [
        ("grant_type", GRANT_TYPE),
        ("client_id", request.client_id),
        ("subject_token", subject),
        ("subject_token_type", ID_TOKEN_TYPE),
        ("requested_token_type", ACCESS_TOKEN_TYPE),
    ];
    let reply = parse_reply(&post_form(request.token_endpoint, &form).await?)?;
    Ok(OidcTokens {
        access_token: reply.access_token,
        expires_at: current_epoch_secs().saturating_add(reply.expires_in),
        ..tokens
    })
}

#[cfg(test)]
#[path = "token_exchange_tests.rs"]
mod tests;
