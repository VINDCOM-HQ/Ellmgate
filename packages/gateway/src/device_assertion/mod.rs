pub mod audit;
mod audit_stats;
mod audit_windows;
pub mod bot;
pub mod cache;
pub mod canonical_query;
pub mod cert;
pub mod evaluate;
pub mod exempt_scope;
pub mod headers;
pub mod message;
pub mod metrics;
pub mod nonce;
pub mod outcome;
pub mod runtime;

use std::sync::Arc;
use std::time::Instant;

use axum::http::{HeaderMap, Method, Uri};
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusal, DeviceRefusalOutcome, DeviceRefusalReason,
};

use self::audit::{ClientRef, OccurrenceRef, RefusalAudit};
use self::cache::CertCache;
use self::evaluate::{Alternates, Caller, Target, evaluate};
use self::nonce::{NonceStore, UnavailableNonceStore};
use self::outcome::{Outcome, Verdict};
use crate::auth_context::AuthContext;
use crate::device_policy::{DevicePolicy, PolicyMode};
use crate::error::GatewayError;
use crate::revocation_feed::readiness::FeedReadinessGate;
use crate::revocation_feed::store::RevocationStore;
use crate::trusted_issuers::anchor::ConsoleAnchor;

#[derive(Clone)]
pub struct DeviceDeps {
    anchor: ConsoleAnchor,
    revocations: RevocationStore,
    cache: CertCache,
    nonces: Arc<dyn NonceStore>,
    audit: RefusalAudit,
    feed_readiness: FeedReadinessGate,
}

impl DeviceDeps {
    #[must_use]
    pub fn new(
        anchor: ConsoleAnchor,
        revocations: RevocationStore,
        nonces: Arc<dyn NonceStore>,
        audit: RefusalAudit,
    ) -> Self {
        Self {
            anchor,
            revocations,
            cache: CertCache::new(),
            nonces,
            audit,
            feed_readiness: FeedReadinessGate::not_consumed(),
        }
    }

    #[must_use]
    pub fn with_feed_readiness(self, feed_readiness: FeedReadinessGate) -> Self {
        Self {
            feed_readiness,
            ..self
        }
    }

    #[must_use]
    pub fn revocations(&self) -> &RevocationStore {
        &self.revocations
    }

    #[must_use]
    pub fn feed_readiness(&self) -> &FeedReadinessGate {
        &self.feed_readiness
    }

    #[must_use]
    pub fn unmanaged() -> Self {
        Self::new(
            ConsoleAnchor::new(),
            RevocationStore::new(),
            Arc::new(UnavailableNonceStore),
            RefusalAudit::disabled(),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceStanding {
    EnrolledDevice,
    NotProven,
}

impl DeviceStanding {
    fn of(verdict: &Verdict, delegated: bool) -> Self {
        let verified = matches!(
            verdict.outcome,
            Outcome::Verified | Outcome::HtuMismatchAdmitted
        );
        if verdict.refusal.is_none() && verified && verdict.device.is_some() && !delegated {
            Self::EnrolledDevice
        } else {
            Self::NotProven
        }
    }
}

#[derive(Clone, Copy)]
pub struct DeviceRequest<'a> {
    pub issuer: Option<crate::device_policy::IssuerKind>,
    pub method: &'a Method,
    pub uri: &'a Uri,
    pub headers: &'a HeaderMap,
    pub facts: &'a crate::request_facts::RequestFacts<'a>,
}

fn observe(verdict: &Verdict) {
    metrics::outcome(verdict.outcome);
    let reason = verdict.reason.map(|reason| reason.as_str());
    if verdict.refusal == Some(DeviceRefusal::EnrolledDeviceRequired)
        && let Some(reason) = verdict.reason
    {
        metrics::required_refusal(reason, PolicyMode::Enforce);
    }
    if verdict.outcome == Outcome::WouldRefuse
        && let Some(reason) = verdict.reason
    {
        metrics::required_refusal(reason, PolicyMode::Report);
        tracing::info!(
            event = "device_assertion",
            outcome = verdict.outcome.label(),
            reason = reason.as_str(),
            "a gateway request would be refused in enforce mode"
        );
        return;
    }
    if verdict.refusal.is_some() {
        tracing::warn!(
            event = "device_assertion",
            outcome = verdict.outcome.label(),
            reason,
            "a gateway request failed the device check"
        );
    } else {
        tracing::debug!(
            event = "device_assertion",
            outcome = verdict.outcome.label(),
            "gateway device check passed"
        );
    }
}

fn audited_outcome(verdict: &Verdict) -> Option<(DeviceRefusalOutcome, DeviceRefusalReason)> {
    let reason = verdict.reason?;
    match verdict.refusal {
        Some(DeviceRefusal::CheckUnavailable) => None,
        Some(_) => Some((DeviceRefusalOutcome::Refused, reason)),
        None if verdict.outcome == Outcome::WouldRefuse && reason.can_be_would_refuse() => {
            Some((DeviceRefusalOutcome::WouldRefuse, reason))
        }
        None => None,
    }
}

fn audited_client(
    issuer: Option<crate::device_policy::IssuerKind>,
    client_id: Option<&str>,
) -> Option<ClientRef<'_>> {
    let issuer = match issuer? {
        crate::device_policy::IssuerKind::Local => DeviceClientIssuer::Local,
        crate::device_policy::IssuerKind::Enterprise => DeviceClientIssuer::Enterprise,
    };
    let client_id = client_id.filter(|id| crate::device_policy::client_id_well_formed(id))?;
    Some(ClientRef { issuer, client_id })
}

fn audit_refusal(
    deps: &DeviceDeps,
    authed: &AuthContext,
    issuer: Option<crate::device_policy::IssuerKind>,
    verdict: &Verdict,
    now_seconds: u64,
) {
    let Some((outcome, reason)) = audited_outcome(verdict) else {
        return;
    };
    let occurrence = OccurrenceRef {
        user_id: authed.user().as_uuid(),
        reason,
        outcome,
        enrollment_id: verdict.device.map(|ids| ids.enrollment_id),
        user_key_id: verdict.device.map(|ids| ids.user_key_id),
        client: audited_client(issuer, authed.client_id()),
    };
    deps.audit.record(occurrence, now_seconds, Instant::now());
}

pub async fn enforce(
    deps: &DeviceDeps,
    policy: &DevicePolicy,
    authed: &AuthContext,
    request: DeviceRequest<'_>,
) -> Result<DeviceStanding, GatewayError> {
    let now_seconds = crate::clock::unix_now();
    let user_id = authed.user().to_string();
    let caller = Caller {
        user_id: &user_id,
        client_id: authed.client_id(),
        issuer: request.issuer,
        exempt_principal: authed.is_integration()
            || authed.is_service()
            || authed.is_console_assertion(),
    };
    let target = Target {
        method: request.method.as_str(),
        htu: &request.facts.htu,
        query: None,
        alternates: Alternates::Request {
            uri: request.uri,
            headers: request.headers,
            peer_trusted: request.facts.peer_trusted,
        },
        bearer: request.facts.access_token.map(|presented| presented.token),
    };
    let verdict = if authed.claims_delegation() {
        let (Some(delegation), Some(crate::device_policy::IssuerKind::Local)) =
            (authed.delegation(), request.issuer)
        else {
            tracing::warn!(
                event = "bot_delegation",
                outcome = "not_local",
                "a delegated token was refused"
            );
            return Err(GatewayError::Unauthenticated);
        };
        bot::evaluate_bot(
            deps,
            request.headers,
            &caller,
            delegation,
            &Target {
                query: request.uri.query(),
                ..target
            },
            now_seconds,
        )
        .await
    } else {
        let verdict = exempt_scope::scope_exempt(
            evaluate(deps, request.headers, &caller, &target, policy, now_seconds).await,
            request.uri.path(),
            policy.mode(),
        );
        if let Some(mode) = policy.mode()
            && verdict.outcome != Outcome::NotApplicable
        {
            deps.audit.evaluated(mode);
        }
        verdict
    };
    observe(&verdict);
    audit_refusal(deps, authed, request.issuer, &verdict, now_seconds);
    match verdict.refusal {
        Some(refusal) => Err(GatewayError::DeviceRefused(refusal)),
        None => Ok(DeviceStanding::of(&verdict, authed.claims_delegation())),
    }
}

#[cfg(any(test, feature = "testing"))]
pub mod test_support;

#[cfg(test)]
#[path = "fixture_tests.rs"]
mod fixture_tests;

#[cfg(test)]
#[path = "evaluate_tests.rs"]
mod evaluate_tests;

#[cfg(test)]
#[path = "report_parity_tests.rs"]
mod report_parity_tests;

#[cfg(test)]
#[path = "bot_tests.rs"]
mod bot_tests;

#[cfg(test)]
#[path = "source_scan_tests.rs"]
mod source_scan_tests;

#[cfg(test)]
#[path = "perf_tests.rs"]
mod perf_tests;

#[cfg(test)]
#[path = "observability_tests.rs"]
mod observability_tests;
