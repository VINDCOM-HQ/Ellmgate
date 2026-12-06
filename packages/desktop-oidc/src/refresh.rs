use crate::id_token::verify_refreshed_id_token;
use crate::refusal::{Source, Verdict};
use crate::{
    OidcTokens, TokenError, current_epoch_secs, discovery, post_token_form, token_set_from_refresh,
};

pub struct RefreshRequest<'a> {
    pub discovery_url: &'a str,
    pub client_id: &'a str,
    pub scopes: &'a [String],
    pub refresh_token: &'a str,
    pub previous_id_token: Option<&'a str>,
}

pub async fn refresh_tokens(request: &RefreshRequest<'_>) -> Result<OidcTokens, TokenError> {
    let found = discovery::discover(request.discovery_url)
        .await
        .map_err(|_| TokenError::NotSent)?;
    let scope = request.scopes.join(" ");
    let form = [
        ("client_id", request.client_id),
        ("grant_type", "refresh_token"),
        ("refresh_token", request.refresh_token),
        ("scope", scope.as_str()),
    ];
    let response = post_token_form(&found.token_endpoint, &form).await?;
    if let Some(refreshed) = response.id_token() {
        verify_refreshed_id_token(
            refreshed,
            request.previous_id_token,
            request.client_id,
            current_epoch_secs(),
        )
        .map_err(TokenError::IdToken)?;
    }
    Ok(token_set_from_refresh(
        response,
        request.refresh_token,
        request.previous_id_token,
    ))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefreshNext {
    RetryLater,
    SignInAgain,
    AccountRefused,
}

pub fn next_after(error: &TokenError, source: Source) -> RefreshNext {
    if error.may_resend_refresh_token() {
        RefreshNext::RetryLater
    } else if error.verdict(source) == Verdict::IdpRefused {
        RefreshNext::AccountRefused
    } else {
        RefreshNext::SignInAgain
    }
}

#[cfg(test)]
#[path = "refresh_tests.rs"]
mod tests;
