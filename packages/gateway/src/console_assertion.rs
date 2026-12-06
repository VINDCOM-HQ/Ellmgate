use axum::http::{HeaderMap, Method};
use redis::aio::ConnectionManager;
use secrecy::{ExposeSecret, SecretString};
use tracing::{error, warn};

use crate::auth::{AuthedUser, JwtVerifier, VerifiedToken};
use crate::error::GatewayError;
use crate::principal::{PrincipalCache, PrincipalResolver};
use crate::redis_support::{Reservation, reserve_once};
use crate::request_facts::{PresentedToken, TokenScheme};
use crate::revocation_feed::credential_epochs::{self, Presented};
use crate::revocation_feed::store::RevocationStore;

pub const CONSOLE_ASSERTION_HEADER: &str = "x-ellmgate-console-assertion";
pub const CONSOLE_ASSERTION_TYP: &str = "console-assertion+jwt";
pub const CONSOLE_ASSERTION_AUDIENCE: &str = "ellmgate-gateway";
pub const CONSOLE_ASSERTION_KID_PREFIX: &str = "ca1-";
pub const ASSISTANT_ROUTE_METHOD: Method = Method::POST;
pub const ASSISTANT_ROUTE_PATH: &str = "/v1/chat/completions";
pub const MAX_ASSERTION_LIFETIME_SECONDS: i64 = 60;

const METHOD_CLAIM: &str = "htm";
const PATH_CLAIM: &str = "htp";
const JTI_CLAIM: &str = "jti";
const MAX_JTI_LEN: usize = 128;
const JTI_TTL_SECONDS: u64 = 180;
const JTI_KEY_PREFIX: &str = "ibgw:console-assertion:jti:";

pub(crate) struct AssertionRequest<'a> {
    pub(crate) method: &'a Method,
    pub(crate) path: &'a str,
    pub(crate) credential: Option<PresentedToken<'a>>,
    pub(crate) assertion: &'a str,
}

pub(crate) struct AssertionTrust<'a> {
    pub(crate) service_token: &'a SecretString,
    pub(crate) verifier: &'a JwtVerifier,
    pub(crate) replay: &'a ConnectionManager,
}

pub(crate) struct PrincipalSources<'a> {
    pub(crate) resolver: &'a dyn PrincipalResolver,
    pub(crate) cache: &'a dyn PrincipalCache,
    pub(crate) revocations: &'a RevocationStore,
}

fn refused(outcome: &'static str) -> GatewayError {
    warn!(
        event = "console_assertion",
        outcome, "a console assertion was refused"
    );
    GatewayError::Unauthenticated
}

pub(crate) fn presented(headers: &HeaderMap) -> Result<Option<&str>, GatewayError> {
    let mut values = headers.get_all(CONSOLE_ASSERTION_HEADER).iter();
    let Some(first) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(refused("assertion_repeated"));
    }
    let assertion = first
        .to_str()
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| refused("assertion_unreadable"))?;
    Ok(Some(assertion))
}

fn admits_route(method: &Method, path: &str) -> bool {
    *method == ASSISTANT_ROUTE_METHOD && path == ASSISTANT_ROUTE_PATH
}

fn service_credential_matches(
    credential: Option<PresentedToken<'_>>,
    expected: &SecretString,
) -> bool {
    credential
        .filter(|presented| presented.scheme == TokenScheme::Bearer)
        .is_some_and(|presented| {
            crate::dpop::constant_time_eq(
                presented.token.as_bytes(),
                expected.expose_secret().as_bytes(),
            )
        })
}

fn claim_str<'a>(verified: &'a VerifiedToken, name: &str) -> Option<&'a str> {
    verified
        .claims
        .extra(name)
        .and_then(serde_json::Value::as_str)
}

fn bound_to(verified: &VerifiedToken, method: &Method, path: &str) -> bool {
    claim_str(verified, METHOD_CLAIM) == Some(method.as_str())
        && claim_str(verified, PATH_CLAIM) == Some(path)
}

fn assertion_id(verified: &VerifiedToken) -> Option<&str> {
    claim_str(verified, JTI_CLAIM).filter(|jti| {
        !jti.is_empty()
            && jti.len() <= MAX_JTI_LEN
            && jti
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
}

async fn reserve(replay: &ConnectionManager, jti: &str) -> Result<(), GatewayError> {
    let key = format!("{JTI_KEY_PREFIX}{jti}");
    match reserve_once(replay, &key, JTI_TTL_SECONDS).await {
        Reservation::Fresh => Ok(()),
        Reservation::Replayed => Err(refused("assertion_replayed")),
        Reservation::Unavailable => {
            error!(
                event = "console_assertion",
                outcome = "replay_cache_unavailable",
                "the console assertion replay cache is unavailable"
            );
            Err(GatewayError::ServiceUnavailable)
        }
    }
}

pub(crate) async fn admit(
    request: &AssertionRequest<'_>,
    trust: &AssertionTrust<'_>,
) -> Result<VerifiedToken, GatewayError> {
    if !admits_route(request.method, request.path) {
        return Err(refused("route_not_admitted"));
    }
    if !service_credential_matches(request.credential, trust.service_token) {
        return Err(refused("service_credential_invalid"));
    }
    let verified = trust
        .verifier
        .verify_console_assertion(request.assertion)
        .await
        .map_err(|error| match error {
            GatewayError::IdentityResolutionUnavailable | GatewayError::ServiceUnavailable => error,
            _ => refused("assertion_invalid"),
        })?;
    if !bound_to(&verified, request.method, request.path) {
        return Err(refused("binding_mismatch"));
    }
    let jti = assertion_id(&verified).ok_or_else(|| refused("assertion_id_invalid"))?;
    crate::auth::admit_session(trust.verifier, &verified)?;
    reserve(trust.replay, jti).await?;
    Ok(verified)
}

pub(crate) async fn authenticate(
    request: &AssertionRequest<'_>,
    trust: &AssertionTrust<'_>,
    sources: &PrincipalSources<'_>,
) -> Result<AuthedUser, GatewayError> {
    let verified = admit(request, trust).await?;
    let user = crate::principal::resolve_authed_user(
        sources.resolver,
        sources.cache,
        &verified.identity,
        &verified.claims,
        None,
    )
    .await?;
    credential_epochs::admit(
        sources.revocations,
        user.user().as_uuid(),
        Presented::Console {
            version: verified.claims.credential_version(),
            issued_at: verified.claims.auth_time().or(verified.claims.issued_at()),
        },
        crate::clock::unix_now(),
    )?;
    Ok(user)
}
