use gateway_core::bot_delegation::{Delegation, DelegationGrant};
use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

use super::bot::evaluate_bot;
use super::evaluate::{Alternates, Caller, Target};
use super::outcome::{Outcome, Verdict};
use super::test_support::{
    BEARER, Binding, CertSpec, Device, DeviceHeaderValues, HTU, Harness, NOW, OTHER_SUBJECT,
    SUBJECT, cert, harness, headers, nonce,
};
use crate::revocation_feed::model::{RevokedEntry, test_thumbprint, test_uuid};
use crate::trusted_issuers::test_support::TrustSigner;

const HOST: &str = "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e";
const REPLICA: &str = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const AT: i64 = NOW as i64;

fn delegation(device: &Device, epoch: u64) -> Delegation {
    Delegation::new(DelegationGrant {
        bot_host_id: test_uuid(HOST),
        replica_id: test_uuid(REPLICA),
        key_thumbprint: test_thumbprint(&device.thumbprint),
        epoch,
        issued_at: AT,
        tools: vec!["recall".to_string()],
        mcp_servers: vec!["docs".to_string()],
    })
    .unwrap_or_else(|| panic!("delegation fixture"))
}

fn caller(user_id: &'static str) -> Caller<'static> {
    Caller {
        user_id,
        client_id: Some("ellmgate-bot-host"),
        issuer: Some(crate::device_policy::IssuerKind::Local),
        exempt_principal: false,
    }
}

fn target() -> Target<'static> {
    Target {
        method: "POST",
        htu: HTU,
        query: None,
        alternates: Alternates::Listed(&[]),
        bearer: Some(BEARER),
    }
}

fn replica_cert(signer: &TrustSigner, device: &Device, subject: &str) -> String {
    cert(
        signer,
        device,
        &CertSpec {
            subject,
            binding: Binding::BotReplica,
            ..CertSpec::default()
        },
    )
}

async fn run(
    harness: &Harness,
    values: &DeviceHeaderValues,
    delegation: &Delegation,
    user: &'static str,
) -> Verdict {
    evaluate_bot(
        &harness.deps,
        &headers(values),
        &caller(user),
        delegation,
        &target(),
        NOW,
    )
    .await
}

fn signed(signer: &TrustSigner, device: &Device, index: u8) -> DeviceHeaderValues {
    DeviceHeaderValues {
        cert: Some(replica_cert(signer, device, SUBJECT)),
        assertion: Some(device.assertion("POST", HTU, BEARER, NOW, &nonce(index))),
    }
}

fn setup() -> (TrustSigner, Device, Harness) {
    let signer = TrustSigner::new(7);
    let harness = harness(Some(&signer));
    (signer, Device::new(3), harness)
}

fn refused(verdict: &Verdict, refusal: DeviceRefusal, reason: DeviceRefusalReason) {
    assert_eq!(
        (verdict.refusal, verdict.reason),
        (Some(refusal), Some(reason)),
        "{verdict:?}"
    );
}

#[tokio::test]
async fn a_replica_certificate_bound_to_cnf_and_a_fresh_assertion_are_admitted() {
    let (signer, device, harness) = setup();
    let verdict = run(
        &harness,
        &signed(&signer, &device, 1),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    assert_eq!(
        (verdict.refusal, verdict.outcome),
        (None, Outcome::Verified),
        "{verdict:?}"
    );
}

#[tokio::test]
async fn a_delegated_token_without_device_headers_is_refused_whatever_the_policy() {
    let (_, device, harness) = setup();
    let verdict = run(
        &harness,
        &DeviceHeaderValues::default(),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    refused(
        &verdict,
        DeviceRefusal::EnrolledDeviceRequired,
        DeviceRefusalReason::NoDevice,
    );
}

#[tokio::test]
async fn a_certificate_for_another_key_than_cnf_is_refused() {
    let (signer, device, harness) = setup();
    let other = Device::new(9);
    let verdict = run(
        &harness,
        &signed(&signer, &other, 1),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::CertInvalid,
    );
}

#[tokio::test]
async fn a_machine_attested_certificate_is_not_a_replica_certificate() {
    let (signer, device, harness) = setup();
    let values = DeviceHeaderValues {
        cert: Some(cert(&signer, &device, &CertSpec::default())),
        assertion: Some(device.assertion("POST", HTU, BEARER, NOW, &nonce(1))),
    };
    let verdict = run(&harness, &values, &delegation(&device, 7), SUBJECT).await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::CertInvalid,
    );
}

#[tokio::test]
async fn a_user_enrolment_certificate_is_not_a_replica_certificate() {
    let (signer, device, harness) = setup();
    let spec = CertSpec {
        subject: SUBJECT,
        binding: Binding::UserEnrollment,
        ..CertSpec::default()
    };
    let values = DeviceHeaderValues {
        cert: Some(cert(&signer, &device, &spec)),
        assertion: Some(device.assertion("POST", HTU, BEARER, NOW, &nonce(1))),
    };
    let verdict = run(&harness, &values, &delegation(&device, 7), SUBJECT).await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::CertInvalid,
    );
}

#[tokio::test]
async fn a_certificate_for_another_user_is_refused() {
    let (signer, device, harness) = setup();
    let values = DeviceHeaderValues {
        cert: Some(replica_cert(&signer, &device, OTHER_SUBJECT)),
        assertion: Some(device.assertion("POST", HTU, BEARER, NOW, &nonce(1))),
    };
    let verdict = run(&harness, &values, &delegation(&device, 7), SUBJECT).await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::WrongSubject,
    );
}

#[tokio::test]
async fn a_replayed_assertion_is_refused() {
    let (signer, device, harness) = setup();
    let values = signed(&signer, &device, 1);
    let first = run(&harness, &values, &delegation(&device, 7), SUBJECT).await;
    assert_eq!(first.refusal, None, "{first:?}");
    let verdict = run(&harness, &values, &delegation(&device, 7), SUBJECT).await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::Replayed,
    );
}

#[tokio::test]
async fn a_stale_epoch_is_refused_once_the_feed_announced_a_newer_one() {
    let (signer, device, harness) = setup();
    harness.revocations.apply(
        &[RevokedEntry::BotEpoch {
            bot_host_id: test_uuid(HOST),
            epoch: 8,
            revoked_at: AT,
        }],
        NOW,
    );
    let stale = run(
        &harness,
        &signed(&signer, &device, 1),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    refused(&stale, DeviceRefusal::Revoked, DeviceRefusalReason::Revoked);
    let current = run(
        &harness,
        &signed(&signer, &device, 2),
        &delegation(&device, 8),
        SUBJECT,
    )
    .await;
    assert_eq!(current.refusal, None, "{current:?}");
}

#[tokio::test]
async fn a_revoked_host_key_or_offboarded_user_is_refused() {
    for index in 0..3 {
        let (signer, device, harness) = setup();
        let entry = match index {
            0 => RevokedEntry::BotHost {
                bot_host_id: test_uuid(HOST),
                revoked_at: AT,
            },
            1 => RevokedEntry::BotKey {
                bot_host_id: test_uuid(HOST),
                key_thumbprint: test_thumbprint(&device.thumbprint),
                revoked_at: AT,
            },
            _ => RevokedEntry::UserOffboarded {
                user_id: test_uuid(SUBJECT),
                revoked_at: AT,
            },
        };
        harness.revocations.apply(&[entry], NOW);
        let verdict = run(
            &harness,
            &signed(&signer, &device, 1),
            &delegation(&device, 7),
            SUBJECT,
        )
        .await;
        refused(
            &verdict,
            DeviceRefusal::Revoked,
            DeviceRefusalReason::Revoked,
        );
    }
}

#[tokio::test]
async fn without_a_console_anchor_or_a_synced_feed_the_check_is_unavailable() {
    let device = Device::new(3);
    let signer = TrustSigner::new(7);
    let unanchored = harness(None);
    let verdict = run(
        &unanchored,
        &signed(&signer, &device, 1),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    assert_eq!(verdict.refusal, Some(DeviceRefusal::CheckUnavailable));
    let anchored = harness(Some(&signer));
    anchored.revocations.reset_for_test();
    let verdict = run(
        &anchored,
        &signed(&signer, &device, 2),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    assert_eq!(verdict.refusal, Some(DeviceRefusal::CheckUnavailable));
}

async fn run_with_query(
    harness: &Harness,
    values: &DeviceHeaderValues,
    delegation: &Delegation,
    query: &'static str,
) -> Verdict {
    evaluate_bot(
        &harness.deps,
        &headers(values),
        &caller(SUBJECT),
        delegation,
        &Target {
            query: Some(query),
            ..target()
        },
        NOW,
    )
    .await
}

#[tokio::test]
async fn the_assertion_covers_the_canonical_query() {
    let (signer, device, harness) = setup();
    let bound = super::canonical_query::bound_htu(HTU, Some("b=2&a=x+y"))
        .unwrap_or_else(|| panic!("bound htu"));
    let values = DeviceHeaderValues {
        cert: Some(replica_cert(&signer, &device, SUBJECT)),
        assertion: Some(device.assertion_over("POST", &bound, BEARER, NOW, &nonce(1))),
    };
    let verdict = run_with_query(&harness, &values, &delegation(&device, 7), "a=x%20y&b=2").await;
    assert_eq!(verdict.refusal, None, "{verdict:?}");
}

#[tokio::test]
async fn an_assertion_that_omits_or_changes_the_query_is_refused() {
    let (signer, device, harness) = setup();
    let bare = signed(&signer, &device, 1);
    let verdict = run_with_query(&harness, &bare, &delegation(&device, 7), "session=other").await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::BadSignature,
    );
    let bound = super::canonical_query::bound_htu(HTU, Some("session=mine"))
        .unwrap_or_else(|| panic!("bound htu"));
    let values = DeviceHeaderValues {
        cert: Some(replica_cert(&signer, &device, SUBJECT)),
        assertion: Some(device.assertion_over("POST", &bound, BEARER, NOW, &nonce(2))),
    };
    let verdict = run_with_query(&harness, &values, &delegation(&device, 7), "session=other").await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::BadSignature,
    );
}

#[tokio::test]
async fn an_offboarding_does_not_refuse_a_token_issued_after_it() {
    let (signer, device, harness) = setup();
    harness.revocations.apply(
        &[RevokedEntry::UserOffboarded {
            user_id: test_uuid(SUBJECT),
            revoked_at: AT - 10,
        }],
        NOW,
    );
    let verdict = run(
        &harness,
        &signed(&signer, &device, 1),
        &delegation(&device, 7),
        SUBJECT,
    )
    .await;
    assert_eq!(verdict.refusal, None, "{verdict:?}");
}

#[tokio::test]
async fn a_request_whose_query_repeats_a_key_is_refused() {
    let (signer, device, harness) = setup();
    let bound =
        super::canonical_query::bound_htu(HTU, Some("a=1")).unwrap_or_else(|| panic!("bound htu"));
    let values = DeviceHeaderValues {
        cert: Some(replica_cert(&signer, &device, SUBJECT)),
        assertion: Some(device.assertion_over("POST", &bound, BEARER, NOW, &nonce(1))),
    };
    let verdict = run_with_query(&harness, &values, &delegation(&device, 7), "a=1&a=1").await;
    refused(
        &verdict,
        DeviceRefusal::AssertionInvalid,
        DeviceRefusalReason::Malformed,
    );
}

#[tokio::test]
async fn an_expired_certificate_for_another_user_never_attributes_that_users_replica() {
    let (signer, device, harness) = setup();
    let foreign = replica_cert(&signer, &device, OTHER_SUBJECT);
    let later = NOW + 3600 + 600;
    for (at, index) in [(NOW, 40u8), (later, 41u8)] {
        let values = DeviceHeaderValues {
            cert: Some(foreign.clone()),
            assertion: Some(device.assertion("POST", HTU, BEARER, at, &nonce(index))),
        };
        let verdict = evaluate_bot(
            &harness.deps,
            &headers(&values),
            &caller(SUBJECT),
            &delegation(&device, 7),
            &target(),
            at,
        )
        .await;
        assert_eq!(
            verdict.refusal,
            Some(DeviceRefusal::AssertionInvalid),
            "{verdict:?}"
        );
        assert_eq!(verdict.device, None, "at {at}: {verdict:?}");
    }
}
