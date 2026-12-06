use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

use super::evaluate::{Alternates, Caller, Target, evaluate};
use super::outcome::{Outcome, Verdict};
use super::test_support::{
    BEARER, Binding, CertSpec, Device, DeviceHeaderValues, ENROLLMENT, HTU, Harness, NOW,
    OTHER_SUBJECT, SUBJECT, cert, harness, headers, nonce,
};
use crate::device_policy::{DevicePolicy, ExemptClient, IssuerKind, PolicyMode};
use crate::revocation_feed::model::RevokedEntry;
use crate::trusted_issuers::test_support::TrustSigner;

const OTHER_HOST_HTU: &str = "https://gateway.internal/api/v1/chat";

fn required() -> DevicePolicy {
    policy_in(PolicyMode::Enforce)
}

fn reported() -> DevicePolicy {
    policy_in(PolicyMode::Report)
}

fn policy_in(mode: PolicyMode) -> DevicePolicy {
    DevicePolicy::from_wire(24, &[exempt(IssuerKind::Local, "ellmgate-webui")], mode)
        .unwrap_or_else(|error| panic!("{error}"))
}

fn exempt(issuer: IssuerKind, client_id: &str) -> ExemptClient {
    ExemptClient {
        issuer,
        client_id: client_id.to_string(),
    }
}

fn caller(client_id: Option<&'static str>) -> Caller<'static> {
    issued_by(IssuerKind::Local, client_id)
}

fn issued_by(issuer: IssuerKind, client_id: Option<&'static str>) -> Caller<'static> {
    Caller {
        user_id: SUBJECT,
        client_id,
        issuer: Some(issuer),
        exempt_principal: false,
    }
}

fn target(alternates: &[String]) -> Target<'_> {
    Target {
        method: "POST",
        htu: HTU,
        query: None,
        alternates: Alternates::Listed(alternates),
        bearer: Some(BEARER),
    }
}

struct Request {
    values: DeviceHeaderValues,
    policy: DevicePolicy,
    caller: Caller<'static>,
    alternates: Vec<String>,
    now: u64,
}

impl Request {
    fn signed(signer: &TrustSigner, device: &Device, spec: &CertSpec<'_>, index: u8) -> Self {
        Self::with(
            cert(signer, device, spec),
            device.assertion("POST", HTU, BEARER, NOW, &nonce(index)),
        )
    }

    fn with(cert: String, assertion: String) -> Self {
        Self {
            values: DeviceHeaderValues {
                cert: Some(cert),
                assertion: Some(assertion),
            },
            policy: DevicePolicy::off(),
            caller: caller(Some("ellmgate-tui")),
            alternates: Vec::new(),
            now: NOW,
        }
    }

    fn absent() -> Self {
        Self {
            values: DeviceHeaderValues::default(),
            ..Self::with(String::new(), String::new())
        }
    }

    fn requiring(self) -> Self {
        Self {
            policy: required(),
            ..self
        }
    }

    fn reporting(self) -> Self {
        Self {
            policy: reported(),
            ..self
        }
    }

    async fn run(&self, harness: &Harness) -> Verdict {
        evaluate(
            &harness.deps,
            &headers(&self.values),
            &self.caller,
            &target(&self.alternates),
            &self.policy,
            self.now,
        )
        .await
    }
}

fn admitted(verdict: &Verdict, outcome: Outcome) {
    assert_eq!(verdict.refusal, None, "{verdict:?}");
    assert_eq!(verdict.outcome, outcome, "{verdict:?}");
}

fn would_refuse(verdict: &Verdict, reason: DeviceRefusalReason) {
    assert_eq!(verdict.refusal, None, "{verdict:?}");
    assert_eq!(verdict.outcome, Outcome::WouldRefuse, "{verdict:?}");
    assert_eq!(verdict.reason, Some(reason), "{verdict:?}");
}

fn refused(verdict: &Verdict, refusal: DeviceRefusal, reason: Option<DeviceRefusalReason>) {
    assert_eq!(verdict.refusal, Some(refusal), "{verdict:?}");
    if reason.is_some() {
        assert_eq!(verdict.reason, reason, "{verdict:?}");
    }
}

fn setup() -> (TrustSigner, Device, Harness) {
    let signer = TrustSigner::new(7);
    let harness = harness(Some(&signer));
    (signer, Device::new(3), harness)
}

#[tokio::test]
async fn a_valid_certificate_and_assertion_are_verified() {
    let (signer, device, harness) = setup();
    let verdict = Request::signed(&signer, &device, &CertSpec::default(), 1)
        .run(&harness)
        .await;
    admitted(&verdict, Outcome::Verified);
    assert_eq!(
        verdict.device.map(|ids| ids.enrollment_id.to_string()),
        Some(ENROLLMENT.to_string())
    );
}

#[tokio::test]
async fn without_device_headers_a_request_is_admitted_while_the_requirement_is_off() {
    let (_, _, harness) = setup();
    admitted(&Request::absent().run(&harness).await, Outcome::Absent);
}

#[tokio::test]
async fn one_device_header_on_its_own_is_malformed() {
    let (signer, device, harness) = setup();
    let mut request = Request::signed(&signer, &device, &CertSpec::default(), 2);
    request.values.assertion = None;
    refused(
        &request.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::Malformed),
    );
}

#[tokio::test]
async fn the_timestamp_window_is_three_hundred_seconds_either_way() {
    let (signer, device, harness) = setup();
    for (index, offset, accepted) in [
        (10u8, 299i64, true),
        (11, -299, true),
        (12, 301, false),
        (13, -301, false),
    ] {
        let ts = NOW.saturating_add_signed(offset);
        let request = Request::with(
            cert(&signer, &device, &CertSpec::default()),
            device.assertion("POST", HTU, BEARER, ts, &nonce(index)),
        );
        let verdict = request.run(&harness).await;
        assert_eq!(
            verdict.refusal.is_none(),
            accepted,
            "offset {offset}: {verdict:?}"
        );
    }
}

#[tokio::test]
async fn a_replayed_nonce_is_refused_for_the_same_key() {
    let (signer, device, harness) = setup();
    let request = Request::signed(&signer, &device, &CertSpec::default(), 20);
    admitted(&request.run(&harness).await, Outcome::Verified);
    refused(
        &request.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::Replayed),
    );
}

#[tokio::test]
async fn an_assertion_for_another_path_method_or_bearer_is_a_forgery() {
    let (signer, device, harness) = setup();
    for assertion in [
        device.assertion(
            "POST",
            "https://gw.example.com/v1/embeddings",
            BEARER,
            NOW,
            &nonce(30),
        ),
        device.assertion("GET", HTU, BEARER, NOW, &nonce(31)),
        device.assertion("POST", HTU, "another-bearer", NOW, &nonce(32)),
        Device::new(4).assertion("POST", HTU, BEARER, NOW, &nonce(33)),
    ] {
        let request = Request::with(cert(&signer, &device, &CertSpec::default()), assertion);
        refused(
            &request.run(&harness).await,
            DeviceRefusal::AssertionInvalid,
            Some(DeviceRefusalReason::BadSignature),
        );
    }
}

#[tokio::test]
async fn a_certificate_for_another_subject_is_refused() {
    let (signer, device, harness) = setup();
    let spec = CertSpec {
        subject: OTHER_SUBJECT,
        ..CertSpec::default()
    };
    refused(
        &Request::signed(&signer, &device, &spec, 40)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::WrongSubject),
    );
}

#[tokio::test]
async fn certificate_expiry_has_a_two_minute_tolerance_and_not_after_none() {
    let (signer, device, harness) = setup();
    let spec = CertSpec {
        iat: NOW - 3600,
        lifetime: 3600,
        ..CertSpec::default()
    };
    refused(
        &Request::signed(&signer, &device, &spec, 41)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertExpired),
    );
    let future = CertSpec {
        iat: NOW + 121,
        ..CertSpec::default()
    };
    refused(
        &Request::signed(&signer, &device, &future, 42)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        None,
    );
    let skewed = CertSpec {
        iat: NOW + 119,
        ..CertSpec::default()
    };
    admitted(
        &Request::signed(&signer, &device, &skewed, 43)
            .run(&harness)
            .await,
        Outcome::Verified,
    );
}

#[tokio::test]
async fn a_forged_certificate_is_refused_even_while_the_requirement_is_off() {
    let (signer, device, harness) = setup();
    let mut header = cert(&signer, &device, &CertSpec::default());
    header.pop();
    header.push('A');
    let request = Request::with(
        header,
        device.assertion("POST", HTU, BEARER, NOW, &nonce(50)),
    );
    refused(
        &request.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
}

#[tokio::test]
async fn a_revoked_user_key_enrolment_or_device_key_is_refused_after_the_signature_verifies() {
    for (index, entry) in [
        (
            60u8,
            RevokedEntry::user_key(ENROLLMENT, &Device::new(3).thumbprint, NOW - 30),
        ),
        (
            61,
            RevokedEntry::enrollment(
                ENROLLMENT,
                "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
                NOW - 30,
            ),
        ),
        (
            62,
            RevokedEntry::enrollment(
                "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
                "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
                NOW - 30,
            ),
        ),
    ] {
        let (signer, device, harness) = setup();
        harness.revocations.apply(&[entry], NOW);
        refused(
            &Request::signed(&signer, &device, &CertSpec::default(), index)
                .run(&harness)
                .await,
            DeviceRefusal::Revoked,
            Some(DeviceRefusalReason::Revoked),
        );
        let forged = Request::with(
            cert(&signer, &device, &CertSpec::default()),
            Device::new(4).assertion("POST", HTU, BEARER, NOW, &nonce(index + 10)),
        );
        refused(
            &forged.run(&harness).await,
            DeviceRefusal::AssertionInvalid,
            Some(DeviceRefusalReason::BadSignature),
        );
    }
}

#[tokio::test]
async fn a_cached_certificate_is_not_served_after_the_anchor_rotates() {
    let (signer, device, harness) = setup();
    admitted(
        &Request::signed(&signer, &device, &CertSpec::default(), 90)
            .run(&harness)
            .await,
        Outcome::Verified,
    );
    let rotated = TrustSigner::new(9);
    harness.deps.anchor.publish(
        &super::test_support::anchor_for(&rotated),
        &std::collections::BTreeSet::new(),
    );
    let hits = harness.deps.cache.hits();
    refused(
        &Request::signed(&signer, &device, &CertSpec::default(), 91)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
    assert_eq!(harness.deps.cache.hits(), hits);
}

#[tokio::test]
async fn a_required_refusal_for_an_htu_mismatch_writes_no_nonce() {
    let (signer, device, harness) = setup();
    let mut request = Request::with(
        cert(&signer, &device, &CertSpec::default()),
        device.assertion("POST", OTHER_HOST_HTU, BEARER, NOW, &nonce(92)),
    )
    .requiring();
    request.alternates = vec![OTHER_HOST_HTU.to_string()];
    refused(
        &request.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::HtuMismatch),
    );
    assert!(harness.nonces.is_empty());
}

#[tokio::test]
async fn an_htu_only_mismatch_is_admitted_while_off_and_refused_while_on() {
    let (signer, device, harness) = setup();
    let make = |index: u8| {
        let mut request = Request::with(
            cert(&signer, &device, &CertSpec::default()),
            device.assertion("POST", OTHER_HOST_HTU, BEARER, NOW, &nonce(index)),
        );
        request.alternates = vec![OTHER_HOST_HTU.to_string()];
        request
    };
    admitted(&make(70).run(&harness).await, Outcome::HtuMismatchAdmitted);
    refused(
        &make(71).requiring().run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::HtuMismatch),
    );
}

#[tokio::test]
async fn an_announced_unknown_signer_is_admitted_while_off_without_a_nonce_and_refused_while_on() {
    let signer = TrustSigner::new(7);
    let rotated = TrustSigner::new(8);
    let harness = super::test_support::harness_announcing(Some(&signer), &[&rotated.kid]);
    let device = Device::new(3);
    let verdict = Request::signed(&rotated, &device, &CertSpec::default(), 80)
        .run(&harness)
        .await;
    admitted(&verdict, Outcome::UnknownSignerAdmitted);
    assert_eq!(
        verdict.device, None,
        "ids from an unverified certificate never reach audit"
    );
    assert!(
        harness.nonces.is_empty(),
        "an unverified certificate writes no nonce"
    );
    refused(
        &Request::signed(&rotated, &device, &CertSpec::default(), 81)
            .requiring()
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::UnknownSigner),
    );
}

#[tokio::test]
async fn a_signer_the_trust_document_never_announced_is_a_forgery() {
    let signer = TrustSigner::new(7);
    let stranger = TrustSigner::new(9);
    let harness = harness(Some(&signer));
    let device = Device::new(3);
    refused(
        &Request::signed(&stranger, &device, &CertSpec::default(), 82)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
}

fn refresh_to(
    harness: &super::test_support::Harness,
    refreshed: &TrustSigner,
) -> tokio::task::JoinHandle<()> {
    let console = harness.deps.anchor.clone();
    console.attach_refresher();
    let refreshed = super::test_support::anchor_for(refreshed);
    tokio::spawn(async move {
        console.refresh_requested().await;
        console.publish(&refreshed, &std::collections::BTreeSet::new());
        console.sync_finished();
    })
}

#[tokio::test]
async fn a_certificate_from_a_just_promoted_key_is_verified_after_an_early_trust_refresh() {
    let signer = TrustSigner::new(7);
    let promoted = TrustSigner::new(8);
    let harness = harness(Some(&signer));
    let syncer = refresh_to(&harness, &promoted);
    let device = Device::new(3);
    let verdict = Request::signed(&promoted, &device, &CertSpec::default(), 83)
        .requiring()
        .run(&harness)
        .await;
    admitted(&verdict, Outcome::Verified);
    syncer
        .await
        .unwrap_or_else(|error| panic!("syncer: {error}"));
}

#[tokio::test]
async fn a_forged_signer_is_still_refused_after_the_early_trust_refresh() {
    let signer = TrustSigner::new(7);
    let stranger = TrustSigner::new(9);
    let harness = harness(Some(&signer));
    let syncer = refresh_to(&harness, &signer);
    let device = Device::new(3);
    refused(
        &Request::signed(&stranger, &device, &CertSpec::default(), 84)
            .run(&harness)
            .await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
    syncer
        .await
        .unwrap_or_else(|error| panic!("syncer: {error}"));
}

#[tokio::test]
async fn a_replay_store_outage_refuses_device_headers_even_while_off() {
    let (signer, device, harness) = setup();
    harness.nonces.go_down();
    for request in [
        Request::signed(&signer, &device, &CertSpec::default(), 90),
        Request::signed(&signer, &device, &CertSpec::default(), 91).requiring(),
    ] {
        refused(
            &request.run(&harness).await,
            DeviceRefusal::CheckUnavailable,
            None,
        );
    }
    admitted(&Request::absent().run(&harness).await, Outcome::Absent);
}

#[tokio::test]
async fn without_a_console_anchor_headers_are_unverifiable() {
    let harness = harness(None);
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    admitted(
        &Request::signed(&signer, &device, &CertSpec::default(), 100)
            .run(&harness)
            .await,
        Outcome::Unverifiable,
    );
    refused(
        &Request::signed(&signer, &device, &CertSpec::default(), 101)
            .requiring()
            .run(&harness)
            .await,
        DeviceRefusal::CheckUnavailable,
        None,
    );
}

#[tokio::test]
async fn integration_and_service_principals_are_not_subject_to_device_checks() {
    let (_, _, harness) = setup();
    let mut request = Request::with("not-a-cert".to_string(), String::new()).requiring();
    request.caller = Caller {
        user_id: SUBJECT,
        client_id: None,
        issuer: None,
        exempt_principal: true,
    };
    admitted(&request.run(&harness).await, Outcome::NotApplicable);
}

#[tokio::test]
async fn the_requirement_admits_fresh_attestation_and_user_enrolments_only() {
    let (signer, device, harness) = setup();
    for (index, binding, refusal) in [
        (110u8, Binding::MachineAttested(NOW - 3600), None),
        (111, Binding::UserEnrollment, None),
        (112, Binding::Asserted, Some(DeviceRefusalReason::Asserted)),
        (
            113,
            Binding::MachineAttested(NOW - 25 * 3600),
            Some(DeviceRefusalReason::AttestationStale),
        ),
    ] {
        let spec = CertSpec {
            binding,
            ..CertSpec::default()
        };
        let verdict = Request::signed(&signer, &device, &spec, index)
            .requiring()
            .run(&harness)
            .await;
        match refusal {
            None => admitted(&verdict, Outcome::Verified),
            Some(reason) => refused(
                &verdict,
                DeviceRefusal::EnrolledDeviceRequired,
                Some(reason),
            ),
        }
    }
}

#[tokio::test]
async fn while_off_an_asserted_or_stale_device_is_still_admitted() {
    let (signer, device, harness) = setup();
    let spec = CertSpec {
        binding: Binding::Asserted,
        ..CertSpec::default()
    };
    admitted(
        &Request::signed(&signer, &device, &spec, 120)
            .run(&harness)
            .await,
        Outcome::Verified,
    );
}

#[tokio::test]
async fn the_requirement_refuses_other_clients_without_headers_and_admits_exempt_browsers() {
    let (_, _, harness) = setup();
    refused(
        &Request::absent().requiring().run(&harness).await,
        DeviceRefusal::EnrolledDeviceRequired,
        Some(DeviceRefusalReason::NoDevice),
    );
    let mut exempt = Request::absent().requiring();
    exempt.caller = caller(Some("ellmgate-webui"));
    admitted(&exempt.run(&harness).await, Outcome::ExemptClient);
    let mut anonymous = Request::absent().requiring();
    anonymous.caller = caller(None);
    refused(
        &anonymous.run(&harness).await,
        DeviceRefusal::EnrolledDeviceRequired,
        None,
    );
}

#[tokio::test]
async fn a_feed_that_never_synced_refuses_device_headers_even_while_off() {
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let harness = harness(Some(&signer));
    harness.revocations.reset_for_test();
    refused(
        &Request::signed(&signer, &device, &CertSpec::default(), 130)
            .run(&harness)
            .await,
        DeviceRefusal::CheckUnavailable,
        None,
    );
    refused(
        &Request::signed(&signer, &device, &CertSpec::default(), 131)
            .requiring()
            .run(&harness)
            .await,
        DeviceRefusal::CheckUnavailable,
        None,
    );
    admitted(&Request::absent().run(&harness).await, Outcome::Absent);
}

#[tokio::test]
async fn a_stale_feed_keeps_enforcing_the_last_known_revocations() {
    let (signer, device, harness) = setup();
    harness.revocations.apply(
        &[RevokedEntry::user_key(
            ENROLLMENT,
            &device.thumbprint,
            NOW - 10,
        )],
        NOW,
    );
    let later = NOW + 600;
    assert!(harness.revocations.health(later).is_stale());
    let at_later = |index: u8, device: &Device| {
        let mut request = Request::with(
            cert(&signer, device, &CertSpec::default()),
            device.assertion("POST", HTU, BEARER, later, &nonce(index)),
        )
        .requiring();
        request.now = later;
        request
    };
    refused(
        &at_later(140, &device).run(&harness).await,
        DeviceRefusal::Revoked,
        None,
    );
    admitted(
        &at_later(141, &Device::new(5)).run(&harness).await,
        Outcome::Verified,
    );
}

#[tokio::test]
async fn exemptions_hold_only_for_the_issuer_they_are_listed_under() {
    let (_, _, harness) = setup();
    let policy = DevicePolicy::from_wire(
        24,
        &[
            exempt(IssuerKind::Local, "ellmgate-webui"),
            exempt(IssuerKind::Enterprise, "webui-spa"),
        ],
        PolicyMode::Enforce,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let run = |caller: Caller<'static>| {
        let mut request = Request::absent();
        request.policy = policy.clone();
        request.caller = caller;
        request
    };
    admitted(
        &run(issued_by(IssuerKind::Enterprise, Some("webui-spa")))
            .run(&harness)
            .await,
        Outcome::ExemptClient,
    );
    admitted(
        &run(issued_by(IssuerKind::Local, Some("ellmgate-webui")))
            .run(&harness)
            .await,
        Outcome::ExemptClient,
    );
    for caller in [
        issued_by(IssuerKind::Enterprise, Some("agent-app")),
        issued_by(IssuerKind::Enterprise, Some("ellmgate-webui")),
        issued_by(IssuerKind::Local, Some("webui-spa")),
    ] {
        refused(
            &run(caller).run(&harness).await,
            DeviceRefusal::EnrolledDeviceRequired,
            Some(DeviceRefusalReason::NoDevice),
        );
    }
    let mut unknown_issuer = run(issued_by(IssuerKind::Local, Some("ellmgate-webui")));
    unknown_issuer.caller.issuer = None;
    refused(
        &unknown_issuer.run(&harness).await,
        DeviceRefusal::EnrolledDeviceRequired,
        None,
    );
}

#[tokio::test]
async fn a_bot_replica_certificate_is_refused_on_the_ordinary_path_whatever_the_policy() {
    let (signer, device, harness) = setup();
    let spec = CertSpec {
        binding: Binding::BotReplica,
        ..CertSpec::default()
    };
    let off = Request::signed(&signer, &device, &spec, 120)
        .run(&harness)
        .await;
    refused(
        &off,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
    let on = Request::signed(&signer, &device, &spec, 121)
        .requiring()
        .run(&harness)
        .await;
    refused(
        &on,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::CertInvalid),
    );
}

#[path = "evaluate_report_tests.rs"]
mod report;
