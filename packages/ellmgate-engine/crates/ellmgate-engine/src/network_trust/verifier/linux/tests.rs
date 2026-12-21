use std::time::Duration;

use rcgen::{BasicConstraints, Certificate, CertificateParams, IsCa, Issuer, KeyPair};

use super::*;

fn ca(name: &str) -> (Certificate, Issuer<'static, KeyPair>) {
    let key = KeyPair::generate().expect("CA key");
    let mut params = CertificateParams::new(vec![name.into()]).expect("CA name");
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, name);
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let certificate = params.self_signed(&key).expect("root certificate");
    (certificate, Issuer::new(params, key))
}

fn verify(trust: &LinuxTrust, leaf: &Certificate, intermediates: &[CertificateDer<'_>]) -> bool {
    let expected = ServerName::try_from("gateway.example.test").expect("hostname");
    let now = UnixTime::since_unix_epoch(Duration::from_secs(1_717_200_000));
    trust
        .verify_server_cert(leaf.der(), intermediates, &expected, &[], now)
        .is_ok()
}

fn leaf(issuer: &Issuer<'_, KeyPair>) -> Certificate {
    let key = KeyPair::generate().expect("server key");
    let params =
        CertificateParams::new(vec![String::from("gateway.example.test")]).expect("hostname");
    params.signed_by(&key, issuer).expect("server certificate")
}

fn verifier(
    trusted: &[&Certificate],
    supplemental: &[&Certificate],
    distrust: Distrust,
) -> LinuxTrust {
    LinuxTrust::from_policy(
        trusted.iter().map(|cert| cert.der().clone()),
        supplemental.iter().map(|cert| cert.der().clone()),
        distrust,
        Arc::new(rustls::crypto::ring::default_provider()),
    )
    .expect("Linux trust policy")
}

#[test]
fn a_deselected_ca_stays_refused_even_when_listed_in_both_trust_sources() {
    let (policy_root, policy_issuer) = ca("deployment-ca");
    let (public_root, public_issuer) = ca("system-ca");
    let baseline = verifier(&[&public_root], &[&policy_root], Distrust::default());
    assert!(verify(&baseline, &leaf(&policy_issuer), &[]));
    let distrust = debian_distrust(b"# TLS roots\n!mozilla/disabled.crt\n", |path| {
        assert_eq!(
            path,
            Path::new("/usr/share/ca-certificates/mozilla/disabled.crt")
        );
        Ok(policy_root.pem().into_bytes())
    })
    .expect("OS deselection");
    let trust = verifier(&[&public_root, &policy_root], &[&policy_root], distrust);
    assert!(verify(&trust, &leaf(&public_issuer), &[]));
    assert!(!verify(&trust, &leaf(&policy_issuer), &[]));
    assert!(
        debian_distrust(b"!../unprotected.crt\n", |_| panic!(
            "outside the protected directory"
        ))
        .is_err()
    );
}

#[test]
fn an_issuer_serial_only_rule_refuses_a_selected_intermediate() {
    let (root, root_issuer) = ca("system-ca");
    let key = KeyPair::generate().expect("intermediate key");
    let mut params =
        CertificateParams::new(vec![String::from("intermediate-ca")]).expect("CA name");
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.serial_number = Some(vec![0xa1, 0x01].into());
    let intermediate = params
        .signed_by(&key, &root_issuer)
        .expect("intermediate certificate");
    let server = leaf(&Issuer::new(params, key));
    let chain = [intermediate.der().clone()];
    assert!(verify(
        &verifier(&[&root], &[], Distrust::default()),
        &server,
        &chain
    ));
    let certificate = parsed(intermediate.der()).expect("intermediate identity");
    let mut distrust = Distrust::default();
    distrust
        .issuer_serials
        .insert(issuer_serial(certificate.issuer().as_raw(), &[0xa1, 0x01]));
    assert!(!verify(&verifier(&[&root], &[], distrust), &server, &chain));
}

#[test]
fn an_issuance_cutoff_applies_to_an_unsent_trust_anchor() {
    let (root, issuer) = ca("system-ca");
    let mut policy = Distrust::default();
    let key = public_key_id(root.der()).expect("root public key");
    policy.issuance_cutoffs.insert(key, 0);
    let server = leaf(&issuer);
    assert!(!verify(&verifier(&[&root], &[], policy), &server, &[]));
}

#[test]
fn an_old_intermediate_cannot_hide_a_leaf_issued_after_the_root_cutoff() {
    let (root, root_issuer) = ca("system-ca");
    let intermediate_key = KeyPair::generate().expect("intermediate key");
    let mut intermediate_params =
        CertificateParams::new(vec![String::from("intermediate-ca")]).expect("CA name");
    intermediate_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    intermediate_params.not_before = rcgen::date_time_ymd(2023, 1, 1);
    let intermediate = intermediate_params
        .signed_by(&intermediate_key, &root_issuer)
        .expect("intermediate certificate");
    let issuer = Issuer::new(intermediate_params, intermediate_key);
    let server_key = KeyPair::generate().expect("server key");
    let mut server_params =
        CertificateParams::new(vec![String::from("gateway.example.test")]).expect("hostname");
    server_params.not_before = rcgen::date_time_ymd(2024, 1, 1);
    let server = server_params
        .signed_by(&server_key, &issuer)
        .expect("server certificate");
    let chain = [intermediate.der().clone()];

    let mut policy = Distrust::default();
    let root_key = public_key_id(root.der()).expect("root public key");
    let cutoff = rcgen::date_time_ymd(2023, 7, 1).unix_timestamp();
    policy.issuance_cutoffs.insert(root_key, cutoff);
    assert!(verify(
        &verifier(&[&root], &[], Distrust::default()),
        &server,
        &chain
    ));
    assert!(!verify(&verifier(&[&root], &[], policy), &server, &chain));
}
