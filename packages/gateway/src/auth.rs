use std::sync::Arc;
use std::time::Duration;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::jwk::{AlgorithmParameters, Jwk, KeyAlgorithm, PublicKeyUse};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::Deserialize;
use tracing::{debug, info, warn};

use crate::config::OidcConfig;
use crate::error::{GatewayError, TokenRejection};
use crate::extensions::BotDelegation;
use crate::principal::{PrincipalCache, PrincipalResolver};
use crate::revocation_feed::credential_epochs::{self, Presented};
use crate::revocation_feed::store::RevocationStore;
use crate::sender_constraint::Presentation;
use crate::trusted_issuers::anchor::ConsoleAnchor;
use crate::trusted_issuers::registry::{TrustedIssuer, TrustedIssuerSet};

pub use gateway_core::auth::{AuthedUser, EllmgateClaims, IdentityClaimConfig};
use gateway_core::bot_delegation::BOT_AZP;
pub use gateway_core::bot_delegation::Delegation;

pub const MAX_JWT_LEN: usize = 8 * 1024;

pub(crate) const CLOCK_SKEW_SECONDS: u64 = 30;

const MAX_IAT_FUTURE_SECONDS: i64 = CLOCK_SKEW_SECONDS as i64;

pub(crate) const MAX_TOKEN_LIFETIME_SECONDS: i64 = 24 * 60 * 60;

#[derive(Debug)]
pub struct VerifiedToken {
    pub claims: EllmgateClaims,
    pub identity: Arc<IdentityClaimConfig>,
    pub require_auth_time: bool,
    pub delegated: bool,
    pub console_issued: bool,
    pub delegation: Option<Arc<Delegation>>,
}

#[derive(Clone)]
pub struct JwtVerifier {
    inner: Arc<JwtVerifierInner>,
    bot: Option<&'static dyn BotDelegation>,
    refresh: Option<ConsoleAnchor>,
}

#[derive(Debug)]
struct Refusal {
    error: GatewayError,
    trust_may_be_stale: bool,
}

impl Refusal {
    fn stale(error: GatewayError) -> Self {
        Self {
            error,
            trust_may_be_stale: true,
        }
    }
}

impl From<GatewayError> for Refusal {
    fn from(error: GatewayError) -> Self {
        Self {
            error,
            trust_may_be_stale: false,
        }
    }
}

struct JwtVerifierInner {
    trust: std::sync::RwLock<Option<Arc<TrustedIssuerSet>>>,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct UnverifiedIssuer {
    #[serde(default)]
    iss: Option<String>,
    #[serde(default)]
    azp: Option<String>,
}

const ACCESS_TOKEN_TYP: &str = "at+jwt";
const ACCESS_TOKEN_MEDIA_TYPE: &str = "application/at+jwt";

pub(crate) fn identity_http_client() -> Result<reqwest::Client, reqwest::Error> {
    crate::outbound::client_builder()
        .https_only(!gateway_core::transport_policy::development())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(3))
        .build()
}

fn unverified_header_claims(token: &str) -> Option<UnverifiedIssuer> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice::<UnverifiedIssuer>(&bytes).ok()
}

fn omits_token_type(token: &str) -> bool {
    token
        .split_once('.')
        .and_then(|(header, _)| URL_SAFE_NO_PAD.decode(header).ok())
        .and_then(|header| {
            serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&header).ok()
        })
        .is_some_and(|header| !header.contains_key("typ"))
}

fn decoding_key(jwk: &Jwk) -> Result<(DecodingKey, Vec<Algorithm>), GatewayError> {
    match &jwk.algorithm {
        AlgorithmParameters::RSA(rsa) => Ok((
            DecodingKey::from_rsa_components(&rsa.n, &rsa.e)
                .map_err(|_| GatewayError::Unauthenticated)?,
            vec![
                Algorithm::RS256,
                Algorithm::RS384,
                Algorithm::RS512,
                Algorithm::PS256,
                Algorithm::PS384,
                Algorithm::PS512,
            ],
        )),
        AlgorithmParameters::EllipticCurve(ec) => Ok((
            DecodingKey::from_ec_components(&ec.x, &ec.y)
                .map_err(|_| GatewayError::Unauthenticated)?,
            vec![Algorithm::ES256, Algorithm::ES384],
        )),
        AlgorithmParameters::OctetKeyPair(okp) => Ok((
            DecodingKey::from_ed_components(&okp.x).map_err(|_| GatewayError::Unauthenticated)?,
            vec![Algorithm::EdDSA],
        )),
        _ => Err(GatewayError::Unauthenticated),
    }
}

fn declared_algorithm(jwk: &Jwk) -> Result<Option<Algorithm>, GatewayError> {
    if matches!(jwk.common.public_key_use, Some(PublicKeyUse::Encryption)) {
        return Err(GatewayError::Unauthenticated);
    }
    let Some(declared) = jwk.common.key_algorithm else {
        return Ok(None);
    };
    let algorithm = match declared {
        KeyAlgorithm::RS256 => Algorithm::RS256,
        KeyAlgorithm::RS384 => Algorithm::RS384,
        KeyAlgorithm::RS512 => Algorithm::RS512,
        KeyAlgorithm::PS256 => Algorithm::PS256,
        KeyAlgorithm::PS384 => Algorithm::PS384,
        KeyAlgorithm::PS512 => Algorithm::PS512,
        KeyAlgorithm::ES256 => Algorithm::ES256,
        KeyAlgorithm::ES384 => Algorithm::ES384,
        KeyAlgorithm::EdDSA => Algorithm::EdDSA,
        _ => return Err(GatewayError::Unauthenticated),
    };
    Ok(Some(algorithm))
}

fn allowed_algorithms(jwk: &Jwk, family: Vec<Algorithm>) -> Result<Vec<Algorithm>, GatewayError> {
    match declared_algorithm(jwk)? {
        None => Ok(family),
        Some(algorithm) if family.contains(&algorithm) => Ok(vec![algorithm]),
        Some(_) => Err(GatewayError::Unauthenticated),
    }
}

fn loggable_kid(kid: &str) -> String {
    kid.chars()
        .filter(char::is_ascii_graphic)
        .take(64)
        .collect()
}

fn validation_for(
    entry: &TrustedIssuer,
    alg: Algorithm,
    allowed: Vec<Algorithm>,
    bot: Option<&dyn BotDelegation>,
) -> Validation {
    let mut validation = Validation::new(alg);
    validation.algorithms = allowed;
    validation.leeway = CLOCK_SKEW_SECONDS;
    validation.validate_exp = false;
    validation.validate_nbf = false;
    if let Some(issuer) = entry.issuer() {
        validation.set_issuer(&[issuer]);
    }
    if let Some(bot) = bot {
        validation.set_audience(&[bot.audience()]);
        validation.set_required_spec_claims(&["exp", "iat", "iss", "aud", "sub"]);
    } else if entry.audiences().is_empty() {
        warn!("JWT audience validation disabled by operator opt-out");
        validation.validate_aud = false;
    } else {
        validation.set_audience(entry.audiences());
    }
    validation
}

fn lifetime_admitted(claims: &EllmgateClaims) -> Result<(), GatewayError> {
    let lifetime = claims
        .issued_at()
        .map(|issued_at| claims.expires_at().saturating_sub(issued_at));
    if lifetime.is_none_or(|lifetime| lifetime > MAX_TOKEN_LIFETIME_SECONDS) {
        debug!(
            ?lifetime,
            "jwt has no issue time or outlives the gateway maximum"
        );
        return Err(GatewayError::TokenRejected(
            TokenRejection::LifetimeExceeded,
        ));
    }
    Ok(())
}

fn token_is_current(claims: &EllmgateClaims, now: i64) -> Result<(), GatewayError> {
    let skew = CLOCK_SKEW_SECONDS as i64;
    if claims.expires_at() < now.saturating_sub(skew) {
        debug!("jwt expired on the gateway clock");
        return Err(GatewayError::TokenRejected(TokenRejection::Expired));
    }
    let not_before = claims.extra("nbf").and_then(serde_json::Value::as_i64);
    if not_before.is_some_and(|not_before| not_before > now.saturating_add(skew)) {
        debug!("jwt not yet valid on the gateway clock");
        return Err(GatewayError::Unauthenticated);
    }
    Ok(())
}

fn still_refused(refused: GatewayError) -> GatewayError {
    if matches!(refused, GatewayError::Unauthenticated) {
        warn!("jwt client is not admitted for its issuer");
    } else {
        debug!("jwt issuer is not trusted by this gateway");
    }
    refused
}

fn admitted(
    entry: &TrustedIssuer,
    claims: &EllmgateClaims,
    bot: Option<&dyn BotDelegation>,
) -> Result<Option<Delegation>, Refusal> {
    let now = crate::clock::unix_now_i64();
    token_is_current(claims, now)?;
    if let Some(iat) = claims.iat
        && iat > now + MAX_IAT_FUTURE_SECONDS
    {
        debug!(iat, "jwt iat too far in future");
        return Err(GatewayError::Unauthenticated.into());
    }
    lifetime_admitted(claims)?;
    if let Some(bot) = bot {
        return Ok(Some(bot.admit(claims)?));
    }
    if claims.client_id() == Some(BOT_AZP) {
        debug!("a bot client token was not admitted as a delegation");
        return Err(GatewayError::Unauthenticated.into());
    }
    if !entry.admits_client(claims.client_id()) {
        debug!("jwt client is not admitted for its issuer in this trust snapshot");
        return Err(Refusal::stale(GatewayError::Unauthenticated));
    }
    if !entry.satisfies_required_claims(claims) {
        warn!("jwt does not carry a claim its issuer requires");
        return Err(GatewayError::Unauthenticated.into());
    }
    Ok(None)
}

impl JwtVerifier {
    pub fn new(oidc: OidcConfig) -> Result<Self, reqwest::Error> {
        let verifier = Self::with_http(identity_http_client()?);
        verifier.install(TrustedIssuerSet::new(
            "static",
            vec![TrustedIssuer::from_oidc_config(&oidc)],
        ));
        Ok(verifier)
    }

    pub fn managed() -> Result<Self, reqwest::Error> {
        Ok(Self::with_http(identity_http_client()?))
    }

    fn with_http(http: reqwest::Client) -> Self {
        Self {
            inner: Arc::new(JwtVerifierInner {
                trust: std::sync::RwLock::new(None),
                http,
            }),
            bot: crate::extensions::current().bot,
            refresh: None,
        }
    }

    #[must_use]
    pub fn refreshing_trust_through(self, anchor: ConsoleAnchor) -> Self {
        Self {
            refresh: Some(anchor),
            ..self
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn with_bot_delegation(self, bot: Option<&'static dyn BotDelegation>) -> Self {
        Self { bot, ..self }
    }

    pub fn install(&self, set: TrustedIssuerSet) {
        let set = Some(Arc::new(set));
        match self.inner.trust.write() {
            Ok(mut guard) => *guard = set,
            Err(poisoned) => *poisoned.into_inner() = set,
        }
    }

    #[must_use]
    pub fn session_policy(&self) -> crate::session_policy::SessionPolicy {
        self.trust()
            .map(|set| set.session_policy())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn issuer_kind(&self, issuer: Option<&str>) -> Option<crate::device_policy::IssuerKind> {
        let issuer = issuer?;
        let set = self.trust()?;
        let entry = set
            .entries()
            .iter()
            .find(|entry| entry.issuer() == Some(issuer))?;
        Some(if entry.remote_cache().is_some() {
            crate::device_policy::IssuerKind::Enterprise
        } else {
            crate::device_policy::IssuerKind::Local
        })
    }

    #[must_use]
    pub fn device_policy(&self) -> crate::device_policy::DevicePolicy {
        self.trust()
            .map(|set| set.device_policy().clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn trust(&self) -> Option<Arc<TrustedIssuerSet>> {
        match self.inner.trust.read() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub async fn verify_session(&self, token: &str) -> Result<VerifiedToken, GatewayError> {
        let verified = self.verify(token).await?;
        admit_session(self, &verified)?;
        Ok(verified)
    }

    pub async fn verify(&self, token: &str) -> Result<VerifiedToken, GatewayError> {
        if token.len() > MAX_JWT_LEN {
            debug!(len = token.len(), "jwt exceeds MAX_JWT_LEN");
            return Err(GatewayError::Unauthenticated);
        }
        let trust = self
            .trust()
            .ok_or(GatewayError::IdentityResolutionUnavailable)?;
        match self.verify_against(&trust, token).await {
            Ok(verified) => Ok(verified),
            Err(refusal) if refusal.trust_may_be_stale => {
                self.verify_after_refresh(&trust, token, refusal.error)
                    .await
            }
            Err(refusal) => Err(refusal.error),
        }
    }

    async fn verify_after_refresh(
        &self,
        seen: &Arc<TrustedIssuerSet>,
        token: &str,
        refused: GatewayError,
    ) -> Result<VerifiedToken, GatewayError> {
        let Some(anchor) = &self.refresh else {
            return Err(still_refused(refused));
        };
        if !anchor.refreshed_for_refused_token().await {
            return Err(still_refused(refused));
        }
        let Some(current) = self.trust().filter(|current| !Arc::ptr_eq(current, seen)) else {
            return Err(still_refused(refused));
        };
        match self.verify_against(&current, token).await {
            Ok(verified) => {
                info!(
                    "a token the previous trust snapshot refused was admitted after an early trust refresh"
                );
                Ok(verified)
            }
            Err(refusal) => Err(still_refused(refusal.error)),
        }
    }

    async fn verify_against(
        &self,
        trust: &TrustedIssuerSet,
        token: &str,
    ) -> Result<VerifiedToken, Refusal> {
        let header = decode_header(token).map_err(|e| {
            debug!(error = %e, "invalid jwt header");
            GatewayError::Unauthenticated
        })?;
        let kid = header.kid.ok_or(GatewayError::Unauthenticated)?;
        let presented = unverified_header_claims(token);
        if trust.is_console_assertion_kid(&kid) {
            debug!("a token signed with a console assertion key was refused as a bearer token");
            return Err(GatewayError::Unauthenticated.into());
        }
        let Some(entry) = trust.select(presented.as_ref().and_then(|claims| claims.iss.as_deref()))
        else {
            debug!("jwt issuer is not trusted in this trust snapshot");
            return Err(Refusal::stale(GatewayError::TokenRejected(
                TokenRejection::Untrusted,
            )));
        };
        if entry.is_console_issuer() && !is_access_token_type(header.typ.as_deref()) {
            debug!("a console token that is not an at+jwt access token was refused");
            return Err(GatewayError::Unauthenticated.into());
        }
        let delegated = entry.is_console_issuer()
            && presented.as_ref().and_then(|claims| claims.iss.as_deref()) == entry.issuer()
            && presented.as_ref().and_then(|claims| claims.azp.as_deref()) == Some(BOT_AZP);
        let bot = match (delegated, self.bot) {
            (false, _) => None,
            (true, Some(bot)) => Some(bot),
            (true, None) => return Err(crate::extensions::refuse_bot_delegation().into()),
        };
        let jwk = entry
            .find_key(&self.inner.http, &kid)
            .await?
            .ok_or(GatewayError::Unauthenticated)?;
        let (key, family) = decoding_key(&jwk)?;
        let allowed = allowed_algorithms(&jwk, family)?;
        let validation = validation_for(&entry, header.alg, allowed, bot);
        let data = decode::<EllmgateClaims>(token, &key, &validation).map_err(|e| {
            let kid = loggable_kid(&kid);
            debug!(error = %e, alg = ?header.alg, %kid, "jwt validation failed");
            rejection_after_decode_failure(token, &key, &validation, e.kind())
        })?;
        if !entry.is_console_issuer()
            && ((header.typ.is_none() && !omits_token_type(token))
                || !entry.admits_external_access_token(header.typ.as_deref(), &data.claims))
        {
            return Err(GatewayError::Unauthenticated.into());
        }
        let delegation = admitted(&entry, &data.claims, bot)?;
        Ok(VerifiedToken {
            claims: data.claims,
            identity: entry.identity().clone(),
            require_auth_time: entry.requires_auth_time(),
            delegated,
            console_issued: entry.is_console_issuer(),
            delegation: delegation.map(Arc::new),
        })
    }
}

fn assertion_validation(
    entry: &TrustedIssuer,
    alg: Algorithm,
    allowed: Vec<Algorithm>,
) -> Validation {
    let mut validation = Validation::new(alg);
    validation.algorithms = allowed;
    validation.leeway = CLOCK_SKEW_SECONDS;
    validation.validate_exp = false;
    validation.validate_nbf = false;
    if let Some(issuer) = entry.issuer() {
        validation.set_issuer(&[issuer]);
    }
    validation.set_audience(&[crate::console_assertion::CONSOLE_ASSERTION_AUDIENCE]);
    validation.set_required_spec_claims(&["exp", "iat", "iss", "aud", "sub"]);
    validation
}

fn sole_assertion_audience(claims: &EllmgateClaims) -> bool {
    claims.extra("aud").and_then(serde_json::Value::as_str)
        == Some(crate::console_assertion::CONSOLE_ASSERTION_AUDIENCE)
}

fn assertion_admitted(entry: &TrustedIssuer, claims: &EllmgateClaims) -> Result<(), GatewayError> {
    let now = crate::clock::unix_now_i64();
    token_is_current(claims, now)?;
    let issued_at = claims.iat.ok_or(GatewayError::Unauthenticated)?;
    if issued_at > now + MAX_IAT_FUTURE_SECONDS {
        return Err(GatewayError::Unauthenticated);
    }
    let lifetime = claims.expires_at().saturating_sub(issued_at);
    if !(1..=crate::console_assertion::MAX_ASSERTION_LIFETIME_SECONDS).contains(&lifetime) {
        return Err(GatewayError::TokenRejected(
            TokenRejection::LifetimeExceeded,
        ));
    }
    if !sole_assertion_audience(claims)
        || claims.client_id() == Some(BOT_AZP)
        || !entry.admits_client(claims.client_id())
        || !entry.satisfies_required_claims(claims)
    {
        return Err(GatewayError::Unauthenticated);
    }
    Ok(())
}

fn is_console_assertion_type(typ: Option<&str>) -> bool {
    typ.is_some_and(|typ| typ.eq_ignore_ascii_case(crate::console_assertion::CONSOLE_ASSERTION_TYP))
}

impl JwtVerifier {
    pub(crate) async fn verify_console_assertion(
        &self,
        token: &str,
    ) -> Result<VerifiedToken, GatewayError> {
        if token.len() > MAX_JWT_LEN {
            return Err(GatewayError::Unauthenticated);
        }
        let header = decode_header(token).map_err(|_| GatewayError::Unauthenticated)?;
        if !is_console_assertion_type(header.typ.as_deref()) {
            return Err(GatewayError::Unauthenticated);
        }
        let kid = header.kid.ok_or(GatewayError::Unauthenticated)?;
        let presented = unverified_header_claims(token);
        let trust = self
            .trust()
            .ok_or(GatewayError::IdentityResolutionUnavailable)?;
        let entry = trust
            .select(presented.as_ref().and_then(|claims| claims.iss.as_deref()))
            .filter(|entry| entry.is_console_issuer())
            .ok_or(GatewayError::TokenRejected(TokenRejection::Untrusted))?;
        let jwk = trust
            .console_assertion_key(&kid)
            .cloned()
            .ok_or(GatewayError::Unauthenticated)?;
        let (key, family) = decoding_key(&jwk)?;
        let allowed = allowed_algorithms(&jwk, family)?;
        let validation = assertion_validation(&entry, header.alg, allowed);
        let data = decode::<EllmgateClaims>(token, &key, &validation).map_err(|e| {
            debug!(error = %e, "console assertion validation failed");
            rejection_after_decode_failure(token, &key, &validation, e.kind())
        })?;
        assertion_admitted(&entry, &data.claims)?;
        Ok(VerifiedToken {
            claims: data.claims,
            identity: entry.identity().clone(),
            require_auth_time: entry.requires_auth_time(),
            delegated: false,
            console_issued: true,
            delegation: None,
        })
    }
}

pub(crate) fn is_access_token_type(typ: Option<&str>) -> bool {
    typ.is_some_and(|typ| {
        typ.eq_ignore_ascii_case(ACCESS_TOKEN_TYP)
            || typ.eq_ignore_ascii_case(ACCESS_TOKEN_MEDIA_TYPE)
    })
}

fn rejection_for_decode_error(kind: &jsonwebtoken::errors::ErrorKind) -> GatewayError {
    use jsonwebtoken::errors::ErrorKind;
    match kind {
        ErrorKind::ExpiredSignature => GatewayError::TokenRejected(TokenRejection::Expired),
        ErrorKind::InvalidSignature | ErrorKind::InvalidIssuer | ErrorKind::InvalidAudience => {
            GatewayError::TokenRejected(TokenRejection::Untrusted)
        }
        _ => GatewayError::Unauthenticated,
    }
}

fn rejection_after_decode_failure(
    token: &str,
    key: &DecodingKey,
    validation: &Validation,
    kind: &jsonwebtoken::errors::ErrorKind,
) -> GatewayError {
    if matches!(kind, jsonwebtoken::errors::ErrorKind::ExpiredSignature) {
        let mut ignoring_expiry = validation.clone();
        ignoring_expiry.validate_exp = false;
        if let Err(other) = decode::<EllmgateClaims>(token, key, &ignoring_expiry) {
            return rejection_for_decode_error(other.kind());
        }
    }
    rejection_for_decode_error(kind)
}

impl FromRequestParts<crate::state::AppState> for AuthedUser {
    type Rejection = GatewayError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &crate::state::AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(context) = crate::auth_context::cached_auth_context(parts)
            .filter(|context| !context.is_integration() && !context.is_service())
        {
            return Ok(AuthedUser::clone(&context));
        }
        let presented = crate::request_facts::presented_token(&parts.headers)
            .filter(|presented| presented.token.len() <= MAX_JWT_LEN)
            .ok_or(GatewayError::Unauthenticated)?;
        crate::auth_context::authenticate_presented(parts, state, presented).await
    }
}

fn presented_credential(verified: &VerifiedToken) -> Presented {
    if verified.console_issued && !verified.delegated {
        return Presented::Console {
            version: verified.claims.credential_version(),
            issued_at: verified.claims.issued_at(),
        };
    }
    let issued_at = if verified.delegated {
        verified.claims.auth_time().or(verified.claims.issued_at())
    } else {
        verified.claims.issued_at()
    };
    Presented::IssuedAt { issued_at }
}

async fn verified_principal(
    verifier: &JwtVerifier,
    resolver: &dyn PrincipalResolver,
    cache: &dyn PrincipalCache,
    presentation: &Presentation<'_>,
) -> Result<(AuthedUser, Presented), GatewayError> {
    let verified = verifier.verify_session(presentation.token.token).await?;
    crate::sender_constraint::admit(&verified.claims, presentation).await?;
    let user = crate::principal::resolve_authed_user(
        resolver,
        cache,
        &verified.identity,
        &verified.claims,
        verified.delegation.clone(),
    )
    .await?;
    if user.claims_delegation() && user.delegation().is_none() {
        debug!("a bot client caller carries no admitted delegation");
        return Err(GatewayError::Unauthenticated);
    }
    Ok((user, presented_credential(&verified)))
}

fn admit_epoch(
    revocations: &RevocationStore,
    user: &AuthedUser,
    presented: Presented,
) -> Result<(), GatewayError> {
    credential_epochs::admit(
        revocations,
        user.user().as_uuid(),
        presented,
        crate::clock::unix_now(),
    )
}

pub async fn authenticate_access_token(
    verifier: &JwtVerifier,
    resolver: &dyn PrincipalResolver,
    cache: &dyn PrincipalCache,
    revocations: &RevocationStore,
    presentation: &Presentation<'_>,
) -> Result<AuthedUser, GatewayError> {
    let (user, presented) = verified_principal(verifier, resolver, cache, presentation).await?;
    admit_epoch(revocations, &user, presented)?;
    Ok(user)
}

pub async fn suspension_explains(
    admin: &dyn crate::admin::AdminClient,
    user: &AuthedUser,
    refusal: GatewayError,
) -> GatewayError {
    match admin.user_status(user.tenant(), user.user()).await {
        Ok(status) if !status.enabled => {
            GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled)
        }
        Ok(status) if status.suspended => {
            GatewayError::Forbidden(crate::error::ForbiddenReason::AccountSuspended)
        }
        _ => refusal,
    }
}

pub async fn authenticate_access_token_explained(
    verifier: &JwtVerifier,
    admin: &Arc<dyn crate::admin::AdminClient>,
    cache: &dyn PrincipalCache,
    revocations: &RevocationStore,
    presentation: &Presentation<'_>,
) -> Result<AuthedUser, GatewayError> {
    let (user, presented) = verified_principal(verifier, admin, cache, presentation).await?;
    match admit_epoch(revocations, &user, presented) {
        Ok(()) => Ok(user),
        Err(refusal) => Err(suspension_explains(admin.as_ref(), &user, refusal).await),
    }
}

pub fn admit_session(verifier: &JwtVerifier, verified: &VerifiedToken) -> Result<(), GatewayError> {
    verified.identity.resolve_tenant(&verified.claims)?;
    if verified.delegated {
        return Ok(());
    }
    verifier.session_policy().evaluate(
        verified.claims.auth_time(),
        verified.require_auth_time,
        unix_now_seconds(),
    )
}

fn unix_now_seconds() -> i64 {
    crate::clock::unix_now_i64()
}

#[cfg(test)]
#[path = "auth_clock_tests.rs"]
mod clock_tests;

#[cfg(test)]
#[path = "auth_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "auth_rejection_tests.rs"]
mod rejection_tests;

#[cfg(test)]
#[path = "auth_bot_community_tests.rs"]
mod bot_community_tests;

#[cfg(test)]
#[path = "auth_access_token_type_tests.rs"]
mod access_token_type_tests;

#[cfg(test)]
#[path = "auth_sender_constraint_tests.rs"]
mod sender_constraint_tests;

#[cfg(test)]
#[path = "auth_console_assertion_tests.rs"]
mod console_assertion_tests;

#[cfg(test)]
#[path = "auth_suspension_tests.rs"]
mod suspension_tests;
