use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, Method, Uri};
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::auth_context::AuthContext;
use ellmgate_gateway::device_assertion::audit::RefusalAudit;
use ellmgate_gateway::device_assertion::metrics::outcome_count;
use ellmgate_gateway::device_assertion::outcome::Outcome;
use ellmgate_gateway::device_assertion::test_support::{
    BEARER, Binding, CertSpec, Device, DeviceHeaderValues, ENROLLMENT, MemoryNonces, NOW, SUBJECT,
    USER_KEY_ID, anchor_for, cert, headers, nonce,
};
use ellmgate_gateway::device_assertion::{DeviceDeps, DeviceRequest, DeviceStanding, enforce};
use ellmgate_gateway::device_policy::{DevicePolicy, IssuerKind, PolicyMode};
use ellmgate_gateway::error::GatewayError;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::request_facts::RequestFacts;
use ellmgate_gateway::revocation_feed::store::RevocationStore;
use ellmgate_gateway::trusted_issuers::anchor::ConsoleAnchor;
use ellmgate_gateway::trusted_issuers::test_signer::TrustSigner;
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusal, DeviceRefusalClient, DeviceRefusalOutcome,
    DeviceRefusalReason,
};

use crate::capture::{capture, install};

const HOST_HTU: &str = "http://gw.example.com/api/v1/chat";

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(NOW, |elapsed| elapsed.as_secs())
}

fn deps(signer: &TrustSigner, audit: RefusalAudit) -> DeviceDeps {
    let anchor = ConsoleAnchor::new();
    anchor.publish(&anchor_for(signer), &std::collections::BTreeSet::new());
    let revocations = RevocationStore::new();
    revocations.mark_synced(unix_now());
    DeviceDeps::new(
        anchor,
        revocations,
        Arc::new(MemoryNonces::default()),
        audit,
    )
}

fn request_headers(cert: String, assertion: String) -> HeaderMap {
    let mut map = headers(&DeviceHeaderValues {
        cert: Some(cert),
        assertion: Some(assertion),
    });
    if let Ok(value) = HeaderValue::from_str(&format!("Bearer {BEARER}")) {
        map.insert(axum::http::header::AUTHORIZATION, value);
    }
    map.insert(
        axum::http::header::HOST,
        HeaderValue::from_static("gw.example.com"),
    );
    map
}

fn subject() -> UserId {
    UserId::new(uuid::Uuid::parse_str(SUBJECT).unwrap_or_default())
}

fn spec(now: u64) -> CertSpec<'static> {
    CertSpec {
        iat: now - 10,
        binding: Binding::MachineAttested(now - 60),
        ..CertSpec::default()
    }
}

async fn run_as(
    deps: &DeviceDeps,
    map: &HeaderMap,
    policy: &DevicePolicy,
    authed: &AuthContext,
    issuer: IssuerKind,
) -> Result<DeviceStanding, GatewayError> {
    let uri: Uri = "/api/v1/chat".parse().unwrap_or_default();
    let facts = RequestFacts::read(&uri, map, None, &[]);
    enforce(
        deps,
        policy,
        authed,
        DeviceRequest {
            issuer: Some(issuer),
            method: &Method::POST,
            uri: &uri,
            headers: map,
            facts: &facts,
        },
    )
    .await
}

#[tokio::test]
async fn a_refusal_logs_only_its_outcome_and_reason_and_audits_allowlisted_ids() {
    install();
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let now = unix_now();
    let (audit, mut queued) = RefusalAudit::channel(8);
    let deps = deps(&signer, audit);
    let certificate = cert(&signer, &device, &spec(now));
    let forged = Device::new(4).assertion("POST", HOST_HTU, BEARER, now, &nonce(201));
    let map = request_headers(certificate.clone(), forged.clone());
    let authed = AuthContext::for_test(TenantId::new(uuid::Uuid::new_v4()), subject());
    let logs = capture();
    let result = run_as(
        &deps,
        &map,
        &DevicePolicy::off(),
        &authed,
        IssuerKind::Local,
    )
    .await;
    assert!(matches!(
        result,
        Err(GatewayError::DeviceRefused(DeviceRefusal::AssertionInvalid))
    ));
    let text = logs.text();
    assert!(text.contains("device_assertion"), "{text}");
    assert!(text.contains("bad_signature"), "{text}");
    for secret in [
        SUBJECT,
        BEARER,
        ENROLLMENT,
        USER_KEY_ID,
        nonce(201).as_str(),
        &certificate[..40],
        &forged[forged.len() - 40..],
        device.thumbprint.as_str(),
    ] {
        assert!(!text.contains(secret), "the log leaked {secret}: {text}");
    }
    let event = queued
        .try_recv()
        .unwrap_or_else(|_| panic!("a refusal is audited"));
    assert_eq!(event.reason, DeviceRefusalReason::BadSignature);
    assert_eq!(event.user_id.to_string(), SUBJECT);
    assert_eq!(
        event.enrollment_id.map(|id| id.to_string()).as_deref(),
        Some(ENROLLMENT)
    );
}

#[tokio::test]
async fn report_mode_admits_a_request_without_device_headers_and_audits_it_as_would_refuse() {
    install();
    let signer = TrustSigner::new(7);
    let (audit, mut queued) = RefusalAudit::channel(8);
    let deps = deps(&signer, audit);
    let before = outcome_count(Outcome::WouldRefuse);
    let logs = capture();
    let authed = AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(uuid::Uuid::new_v4()),
        subject(),
        "ellmgate-tui",
    ));
    let mut bearer_only = HeaderMap::new();
    if let Ok(value) = HeaderValue::from_str(&format!("Bearer {BEARER}")) {
        bearer_only.insert(axum::http::header::AUTHORIZATION, value);
    }
    let report = DevicePolicy::from_wire(24, &[], PolicyMode::Report)
        .unwrap_or_else(|error| panic!("{error}"));
    assert!(
        run_as(
            &deps,
            &bearer_only,
            &report,
            &authed,
            IssuerKind::Enterprise
        )
        .await
        .is_ok()
    );
    assert!(outcome_count(Outcome::WouldRefuse) > before);
    let event = queued
        .try_recv()
        .unwrap_or_else(|_| panic!("a report-mode admission is audited"));
    assert_eq!(event.outcome, DeviceRefusalOutcome::WouldRefuse);
    assert_eq!(event.reason, DeviceRefusalReason::NoDevice);
    assert_eq!(event.user_id.to_string(), SUBJECT);
    assert_eq!(event.enrollment_id, None);
    assert_eq!(event.count, 1);
    assert_eq!(
        event.client,
        Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Enterprise,
            client_id: "ellmgate-tui".to_string(),
        })
    );
    let text = logs.text();
    assert!(text.contains("would_refuse"), "{text}");
    assert!(
        !text.contains(SUBJECT),
        "the log leaked the subject: {text}"
    );
    assert!(!text.contains(BEARER), "the log leaked the bearer: {text}");
}
