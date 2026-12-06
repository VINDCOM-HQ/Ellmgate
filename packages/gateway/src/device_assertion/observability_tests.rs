use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, Method, Uri};
use gateway_core::device_refusal::DeviceRefusal;

use super::audit::RefusalAudit;
use super::test_support::{
    BEARER, CertSpec, Device, DeviceHeaderValues, MemoryNonces, NOW, SUBJECT, anchor_for, cert,
    headers, nonce,
};
use super::{DeviceDeps, DeviceRequest, DeviceStanding, enforce};
use crate::auth_context::AuthContext;
use crate::device_policy::DevicePolicy;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::revocation_feed::store::RevocationStore;
use crate::trusted_issuers::anchor::ConsoleAnchor;
use crate::trusted_issuers::test_support::TrustSigner;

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

fn authed() -> AuthContext {
    let user = uuid::Uuid::parse_str(SUBJECT).unwrap_or_default();
    AuthContext::for_test(TenantId::new(uuid::Uuid::new_v4()), UserId::new(user))
}

async fn run(deps: &DeviceDeps, map: &HeaderMap) -> Result<DeviceStanding, GatewayError> {
    run_with(deps, map, &DevicePolicy::off()).await
}

async fn run_with(
    deps: &DeviceDeps,
    map: &HeaderMap,
    policy: &DevicePolicy,
) -> Result<DeviceStanding, GatewayError> {
    let uri: Uri = "/api/v1/chat".parse().unwrap_or_default();
    let facts = crate::request_facts::RequestFacts::read(&uri, map, None, &[]);
    enforce(
        deps,
        policy,
        &authed(),
        DeviceRequest {
            issuer: Some(crate::device_policy::IssuerKind::Local),
            method: &Method::POST,
            uri: &uri,
            headers: map,
            facts: &facts,
        },
    )
    .await
}

fn spec(now: u64) -> CertSpec<'static> {
    CertSpec {
        iat: now - 10,
        binding: super::test_support::Binding::MachineAttested(now - 60),
        ..CertSpec::default()
    }
}

#[tokio::test]
async fn the_gate_admits_a_valid_device_through_the_reconstructed_request_url() {
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let now = unix_now();
    let deps = deps(&signer, RefusalAudit::disabled());
    let map = request_headers(
        cert(&signer, &device, &spec(now)),
        device.assertion("POST", HOST_HTU, BEARER, now, &nonce(200)),
    );
    assert!(matches!(
        run(&deps, &map).await,
        Ok(DeviceStanding::EnrolledDevice)
    ));
}

#[tokio::test]
async fn a_request_without_a_device_assertion_proves_no_enrolled_device() {
    let signer = TrustSigner::new(7);
    let deps = deps(&signer, RefusalAudit::disabled());
    assert!(matches!(
        run(&deps, &bearer_only()).await,
        Ok(DeviceStanding::NotProven)
    ));
}

#[tokio::test]
async fn a_certificate_from_another_console_never_proves_an_enrolled_device() {
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let now = unix_now();
    let deps = deps(&TrustSigner::new(8), RefusalAudit::disabled());
    let map = request_headers(
        cert(&signer, &device, &spec(now)),
        device.assertion("POST", HOST_HTU, BEARER, now, &nonce(202)),
    );
    assert!(!matches!(
        run(&deps, &map).await,
        Ok(DeviceStanding::EnrolledDevice)
    ));
}

fn authed_with_client(client_id: &str) -> AuthContext {
    let user = uuid::Uuid::parse_str(SUBJECT).unwrap_or_default();
    AuthContext::oidc(crate::auth::AuthedUser::for_test_with_client(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(user),
        client_id,
    ))
}

async fn run_as(
    deps: &DeviceDeps,
    map: &HeaderMap,
    policy: &DevicePolicy,
    authed: &AuthContext,
) -> Result<DeviceStanding, GatewayError> {
    let uri: Uri = "/api/v1/chat".parse().unwrap_or_default();
    let facts = crate::request_facts::RequestFacts::read(&uri, map, None, &[]);
    enforce(
        deps,
        policy,
        authed,
        DeviceRequest {
            issuer: Some(crate::device_policy::IssuerKind::Enterprise),
            method: &Method::POST,
            uri: &uri,
            headers: map,
            facts: &facts,
        },
    )
    .await
}

fn bearer_only() -> HeaderMap {
    let mut map = HeaderMap::new();
    if let Ok(value) = HeaderValue::from_str(&format!("Bearer {BEARER}")) {
        map.insert(axum::http::header::AUTHORIZATION, value);
    }
    map
}

fn report_policy() -> DevicePolicy {
    DevicePolicy::from_wire(24, &[], crate::device_policy::PolicyMode::Report)
        .unwrap_or_else(|error| panic!("{error}"))
}

#[tokio::test]
async fn repeated_report_mode_admissions_are_aggregated_into_one_queued_record() {
    let signer = TrustSigner::new(7);
    let (audit, mut queued) = RefusalAudit::channel(8);
    let deps = deps(&signer, audit);
    let authed = authed_with_client("ellmgate-tui");
    for _ in 0..25 {
        assert!(
            run_as(&deps, &bearer_only(), &report_policy(), &authed)
                .await
                .is_ok()
        );
    }
    assert!(queued.try_recv().is_ok());
    assert!(
        queued.try_recv().is_err(),
        "repeats wait for the window tail"
    );
    let tail: u32 = queued.drain_all().iter().map(|event| event.count).sum();
    assert_eq!(tail, 24);
}

#[tokio::test]
async fn a_client_id_outside_the_wire_contract_is_left_out_of_the_record() {
    let signer = TrustSigner::new(7);
    let (audit, mut queued) = RefusalAudit::channel(8);
    let deps = deps(&signer, audit);
    let authed = authed_with_client("bad client");
    assert!(
        run_as(&deps, &bearer_only(), &report_policy(), &authed)
            .await
            .is_ok()
    );
    let event = queued.try_recv().unwrap_or_else(|_| panic!("audited"));
    assert_eq!(event.client, None);
}

#[tokio::test]
async fn an_unavailable_check_is_never_audited() {
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let now = unix_now();
    let (audit, mut queued) = RefusalAudit::channel(8);
    let anchor = ConsoleAnchor::new();
    anchor.publish(&anchor_for(&signer), &std::collections::BTreeSet::new());
    let deps = DeviceDeps::new(
        anchor,
        RevocationStore::new(),
        Arc::new(MemoryNonces::default()),
        audit,
    );
    let map = request_headers(
        cert(&signer, &device, &spec(now)),
        device.assertion("POST", HOST_HTU, BEARER, now, &nonce(202)),
    );
    assert!(matches!(
        run(&deps, &map).await,
        Err(GatewayError::DeviceRefused(DeviceRefusal::CheckUnavailable))
    ));
    assert!(queued.try_recv().is_err());
}

#[tokio::test]
async fn requests_the_gate_evaluates_under_a_policy_are_counted_for_the_heartbeat() {
    let signer = TrustSigner::new(7);
    let (audit, queued) = RefusalAudit::channel(8);
    let deps = deps(&signer, audit);
    let authed = authed_with_client("ellmgate-tui");
    for _ in 0..3 {
        assert!(
            run_as(&deps, &bearer_only(), &report_policy(), &authed)
                .await
                .is_ok()
        );
    }
    assert!(run(&deps, &bearer_only()).await.is_ok());
    let counts = queued.counts();
    assert_eq!(counts.evaluated_report, 3);
    assert_eq!(counts.evaluated_enforce, 0);
    assert_eq!(counts.would_refuse, 3);
}
