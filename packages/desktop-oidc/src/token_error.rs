use crate::refusal::{Rejection, Source, Verdict};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TokenError {
    NotSent,
    Indeterminate,
    Rejected(Rejection),
    InvalidResponse,
    WrongTokenType,
    IdToken(String),
}

impl TokenError {
    pub fn verdict(&self, source: Source) -> Verdict {
        match self {
            Self::Rejected(rejection) => rejection.verdict(source),
            _ => Verdict::Other,
        }
    }

    pub fn may_resend_refresh_token(&self) -> bool {
        matches!(self, Self::NotSent)
    }

    pub fn is_definitive_refusal(&self) -> bool {
        matches!(self, Self::Rejected(rejection) if rejection.is_invalid_grant() || rejection.status == 401)
    }
}

impl std::fmt::Display for TokenError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotSent => formatter.write_str("Could not reach the identity provider"),
            Self::Indeterminate => {
                formatter.write_str("The identity provider did not answer the token request")
            }
            Self::Rejected(rejection) => write!(
                formatter,
                "The identity provider refused the token request ({}: {})",
                rejection.status, rejection.error
            ),
            Self::InvalidResponse => {
                formatter.write_str("The identity provider's token reply is not valid")
            }
            Self::WrongTokenType => {
                formatter.write_str("The identity provider issued a token type this app cannot use")
            }
            Self::IdToken(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for TokenError {}

pub fn send_failure(error: &reqwest::Error) -> TokenError {
    if error.is_connect() || error.is_builder() {
        TokenError::NotSent
    } else {
        TokenError::Indeterminate
    }
}
