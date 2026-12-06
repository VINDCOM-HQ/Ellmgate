use std::time::{Duration, Instant};

use super::evaluate::{Alternates, Caller, Target, evaluate};
use super::outcome::Outcome;
use super::test_support::{
    BEARER, CertSpec, Device, DeviceHeaderValues, HTU, NOW, SUBJECT, cert, harness, headers,
};
use crate::device_policy::DevicePolicy;
use crate::trusted_issuers::test_support::TrustSigner;

fn nonce_for(index: u32) -> String {
    let mut bytes = [0u8; 16];
    bytes[..4].copy_from_slice(&index.to_be_bytes());
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
}

async fn timed(iterations: u32) -> (Vec<Duration>, u64) {
    let signer = TrustSigner::new(7);
    let device = Device::new(3);
    let harness = harness(Some(&signer));
    let certificate = cert(&signer, &device, &CertSpec::default());
    let caller = Caller {
        user_id: SUBJECT,
        client_id: Some("ellmgate-tui"),
        issuer: Some(crate::device_policy::IssuerKind::Local),
        exempt_principal: false,
    };
    let target = Target {
        method: "POST",
        htu: HTU,
        query: None,
        alternates: Alternates::Listed(&[]),
        bearer: Some(BEARER),
    };
    let hits_before = harness.deps.cache.hits();
    let mut samples = Vec::with_capacity(iterations as usize);
    for index in 0..iterations {
        let values = DeviceHeaderValues {
            cert: Some(certificate.clone()),
            assertion: Some(device.assertion("POST", HTU, BEARER, NOW, &nonce_for(index))),
        };
        let map = headers(&values);
        let started = Instant::now();
        let verdict = evaluate(
            &harness.deps,
            &map,
            &caller,
            &target,
            &DevicePolicy::off(),
            NOW,
        )
        .await;
        samples.push(started.elapsed());
        assert_eq!(verdict.outcome, Outcome::Verified, "{verdict:?}");
    }
    (
        samples,
        harness.deps.cache.hits().saturating_sub(hits_before),
    )
}

#[tokio::test]
async fn a_repeated_certificate_is_verified_once_and_then_served_from_the_cache() {
    let (_, hits) = timed(3).await;
    assert_eq!(
        hits, 2,
        "expected exactly the second and third requests to hit this cache"
    );
}

#[tokio::test]
#[ignore = "benchmark: cargo test --lib device_assertion::perf_tests -- --ignored --nocapture (use --release for representative numbers)"]
async fn a_cached_certificate_makes_warm_device_checks_cheaper_than_the_first() {
    let (mut samples, _) = timed(2_000).await;
    let cold = samples.remove(0);
    samples.sort_unstable();
    let p50 = samples[samples.len() / 2];
    let p95 = samples[samples.len() * 95 / 100];
    eprintln!("device check: cold {cold:?}, warm p50 {p50:?}, warm p95 {p95:?}");
    assert!(
        p50 < cold,
        "warm p50 {p50:?} is not below the cold check {cold:?}"
    );
}
