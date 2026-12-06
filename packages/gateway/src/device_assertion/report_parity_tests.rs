use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

use super::evaluate::{Alternates, Caller, Target, evaluate};
use super::outcome::{Outcome, Verdict};
use super::test_support::{
    BEARER, Binding, CertSpec, Device, DeviceHeaderValues, ENROLLMENT, HTU, Harness, NOW,
    OTHER_SUBJECT, SUBJECT, cert, harness, harness_announcing, headers, nonce,
};
use crate::device_policy::{DevicePolicy, ExemptClient, IssuerKind, PolicyMode};
use crate::revocation_feed::model::RevokedEntry;
use crate::trusted_issuers::test_support::TrustSigner;

const OTHER_HOST_HTU: &str = "https://gateway.internal/api/v1/chat";
const EXEMPT_CLIENT: &str = "ellmgate-webui";

#[derive(Clone, Copy)]
enum Signer {
    Pinned,
    Announced,
}

#[derive(Clone, Copy)]
enum Fault {
    None,
    Revoked,
    NoAnchor,
    NoncesDown,
}

#[derive(Clone, Copy)]
enum Headers {
    Absent,
    Malformed,
    Signed {
        signer: Signer,
        subject: &'static str,
        binding: Binding,
        expired: bool,
        signed_htu: &'static str,
        forged: bool,
    },
}

#[derive(Clone, Copy)]
struct Case {
    name: &'static str,
    headers: Headers,
    client_id: Option<&'static str>,
    fault: Fault,
}

const fn signed(signer: Signer, binding: Binding) -> Headers {
    Headers::Signed {
        signer,
        subject: SUBJECT,
        binding,
        expired: false,
        signed_htu: HTU,
        forged: false,
    }
}

const FRESH: Binding = Binding::MachineAttested(NOW - 60);
const STALE: Binding = Binding::MachineAttested(NOW - 25 * 3600);

const fn case(name: &'static str, headers: Headers) -> Case {
    Case {
        name,
        headers,
        client_id: Some("ellmgate-tui"),
        fault: Fault::None,
    }
}

const fn exempt_case(name: &'static str, headers: Headers) -> Case {
    Case {
        client_id: Some(EXEMPT_CLIENT),
        ..case(name, headers)
    }
}

const fn faulted(name: &'static str, headers: Headers, fault: Fault) -> Case {
    Case {
        fault,
        ..case(name, headers)
    }
}

const fn moved(signer: Signer, binding: Binding) -> Headers {
    Headers::Signed {
        signer,
        subject: SUBJECT,
        binding,
        expired: false,
        signed_htu: OTHER_HOST_HTU,
        forged: false,
    }
}

const fn expired(signer: Signer, subject: &'static str) -> Headers {
    Headers::Signed {
        signer,
        subject,
        binding: FRESH,
        expired: true,
        signed_htu: HTU,
        forged: false,
    }
}

const fn other_subject(signer: Signer) -> Headers {
    Headers::Signed {
        signer,
        subject: OTHER_SUBJECT,
        binding: FRESH,
        expired: false,
        signed_htu: HTU,
        forged: false,
    }
}

const fn forged(signer: Signer) -> Headers {
    Headers::Signed {
        signer,
        subject: SUBJECT,
        binding: FRESH,
        expired: false,
        signed_htu: HTU,
        forged: true,
    }
}

const CASES: [Case; 26] = [
    case("absent headers", Headers::Absent),
    exempt_case("absent headers from an exempt browser", Headers::Absent),
    case("malformed headers", Headers::Malformed),
    case("fresh attestation", signed(Signer::Pinned, FRESH)),
    case(
        "user enrolment",
        signed(Signer::Pinned, Binding::UserEnrollment),
    ),
    case(
        "asserted binding",
        signed(Signer::Pinned, Binding::Asserted),
    ),
    case("stale attestation", signed(Signer::Pinned, STALE)),
    exempt_case(
        "asserted binding from an exempt browser",
        signed(Signer::Pinned, Binding::Asserted),
    ),
    case(
        "bot replica certificate",
        signed(Signer::Pinned, Binding::BotReplica),
    ),
    case("unknown signer", signed(Signer::Announced, FRESH)),
    case(
        "unknown signer with an asserted binding",
        signed(Signer::Announced, Binding::Asserted),
    ),
    exempt_case(
        "unknown signer from an exempt browser",
        signed(Signer::Announced, FRESH),
    ),
    case(
        "unknown signer on a moved URL",
        moved(Signer::Announced, FRESH),
    ),
    case(
        "expired unknown signer",
        expired(Signer::Announced, SUBJECT),
    ),
    case(
        "unknown signer for another user",
        other_subject(Signer::Announced),
    ),
    case("forged unknown signer", forged(Signer::Announced)),
    case("URL rewritten by a proxy", moved(Signer::Pinned, FRESH)),
    exempt_case(
        "URL rewritten by a proxy for an exempt browser",
        moved(Signer::Pinned, FRESH),
    ),
    case(
        "URL rewritten by a proxy with a stale attestation",
        moved(Signer::Pinned, STALE),
    ),
    case("expired certificate", expired(Signer::Pinned, SUBJECT)),
    case(
        "certificate for another user",
        other_subject(Signer::Pinned),
    ),
    case("forged assertion", forged(Signer::Pinned)),
    faulted(
        "revoked device",
        signed(Signer::Pinned, FRESH),
        Fault::Revoked,
    ),
    faulted(
        "revoked device behind an unknown signer",
        signed(Signer::Announced, FRESH),
        Fault::Revoked,
    ),
    faulted(
        "no console anchor",
        signed(Signer::Pinned, FRESH),
        Fault::NoAnchor,
    ),
    faulted(
        "replay store outage",
        signed(Signer::Pinned, FRESH),
        Fault::NoncesDown,
    ),
];

fn policy(mode: PolicyMode) -> DevicePolicy {
    DevicePolicy::from_wire(
        24,
        &[ExemptClient {
            issuer: IssuerKind::Local,
            client_id: EXEMPT_CLIENT.to_string(),
        }],
        mode,
    )
    .unwrap_or_else(|error| panic!("{error}"))
}

struct Keys {
    pinned: TrustSigner,
    announced: TrustSigner,
    device: Device,
}

fn keys() -> Keys {
    Keys {
        pinned: TrustSigner::new(7),
        announced: TrustSigner::new(8),
        device: Device::new(3),
    }
}

fn harness_for(keys: &Keys, fault: Fault) -> Harness {
    let harness = match fault {
        Fault::NoAnchor => harness(None),
        _ => harness_announcing(Some(&keys.pinned), &[&keys.announced.kid]),
    };
    match fault {
        Fault::Revoked => {
            harness.revocations.apply(
                &[RevokedEntry::user_key(
                    ENROLLMENT,
                    &keys.device.thumbprint,
                    NOW - 30,
                )],
                NOW,
            );
        }
        Fault::NoncesDown => harness.nonces.go_down(),
        Fault::None | Fault::NoAnchor => {}
    }
    harness
}

fn header_values(keys: &Keys, headers: Headers) -> DeviceHeaderValues {
    match headers {
        Headers::Absent => DeviceHeaderValues::default(),
        Headers::Malformed => DeviceHeaderValues {
            cert: Some("not-a-certificate".to_string()),
            assertion: None,
        },
        Headers::Signed {
            signer,
            subject,
            binding,
            expired,
            signed_htu,
            forged,
        } => {
            let issuer = match signer {
                Signer::Pinned => &keys.pinned,
                Signer::Announced => &keys.announced,
            };
            let spec = CertSpec {
                subject,
                binding,
                iat: if expired { NOW - 7200 } else { NOW - 10 },
                lifetime: 3600,
            };
            let assertion_key = if forged {
                Device::new(4)
            } else {
                Device::new(3)
            };
            DeviceHeaderValues {
                cert: Some(cert(issuer, &keys.device, &spec)),
                assertion: Some(assertion_key.assertion(
                    "POST",
                    signed_htu,
                    BEARER,
                    NOW,
                    &nonce(1),
                )),
            }
        }
    }
}

async fn run(case: &Case, mode: PolicyMode) -> Verdict {
    let keys = keys();
    let harness = harness_for(&keys, case.fault);
    let alternates = vec![OTHER_HOST_HTU.to_string()];
    let caller = Caller {
        user_id: SUBJECT,
        client_id: case.client_id,
        issuer: Some(IssuerKind::Local),
        exempt_principal: false,
    };
    let target = Target {
        method: "POST",
        htu: HTU,
        query: None,
        alternates: Alternates::Listed(&alternates),
        bearer: Some(BEARER),
    };
    evaluate(
        &harness.deps,
        &headers(&header_values(&keys, case.headers)),
        &caller,
        &target,
        &policy(mode),
        NOW,
    )
    .await
}

fn enforce_refuses(verdict: &Verdict) -> bool {
    verdict.reason.is_some()
        && verdict.refusal.is_some()
        && verdict.refusal != Some(DeviceRefusal::CheckUnavailable)
}

fn report_flags(verdict: &Verdict) -> bool {
    verdict.reason.is_some()
        && match verdict.refusal {
            Some(DeviceRefusal::CheckUnavailable) => false,
            Some(_) => true,
            None => verdict.outcome == Outcome::WouldRefuse,
        }
}

#[tokio::test]
async fn report_mode_flags_exactly_the_requests_enforce_refuses() {
    let mut mismatches = Vec::new();
    for case in &CASES {
        let enforce = run(case, PolicyMode::Enforce).await;
        let report = run(case, PolicyMode::Report).await;
        if enforce_refuses(&enforce) != report_flags(&report) {
            mismatches.push(format!(
                "{}: enforce {enforce:?} report {report:?}",
                case.name
            ));
        }
    }
    assert!(mismatches.is_empty(), "{mismatches:#?}");
}

#[tokio::test]
async fn report_mode_would_refuse_an_unknown_signer_without_attributing_a_device() {
    let case = case("unknown signer", signed(Signer::Announced, FRESH));
    let verdict = run(&case, PolicyMode::Report).await;
    assert_eq!(verdict.refusal, None, "{verdict:?}");
    assert_eq!(verdict.outcome, Outcome::WouldRefuse, "{verdict:?}");
    assert_eq!(verdict.reason, Some(DeviceRefusalReason::UnknownSigner));
    assert_eq!(verdict.device, None);
}

#[tokio::test]
async fn report_mode_would_refuse_an_unknown_signer_even_for_an_exempt_browser() {
    let case = exempt_case("exempt unknown signer", signed(Signer::Announced, FRESH));
    let verdict = run(&case, PolicyMode::Report).await;
    assert_eq!(verdict.outcome, Outcome::WouldRefuse, "{verdict:?}");
    assert_eq!(verdict.reason, Some(DeviceRefusalReason::UnknownSigner));
}

#[tokio::test]
async fn report_mode_would_refuse_a_rewritten_url_and_names_the_device() {
    for case in [
        case("moved", moved(Signer::Pinned, FRESH)),
        exempt_case("moved exempt", moved(Signer::Pinned, FRESH)),
        case("moved and stale", moved(Signer::Pinned, STALE)),
    ] {
        let verdict = run(&case, PolicyMode::Report).await;
        assert_eq!(verdict.refusal, None, "{}: {verdict:?}", case.name);
        assert_eq!(verdict.outcome, Outcome::WouldRefuse, "{}", case.name);
        assert_eq!(
            verdict.reason,
            Some(DeviceRefusalReason::HtuMismatch),
            "{}",
            case.name
        );
        assert_eq!(
            verdict.device.map(|ids| ids.enrollment_id.to_string()),
            Some(ENROLLMENT.to_string()),
            "{}",
            case.name
        );
    }
}

#[tokio::test]
async fn with_the_requirement_off_rotation_and_proxy_faults_are_still_admitted() {
    let keys = keys();
    let harness = harness_for(&keys, Fault::None);
    let alternates = vec![OTHER_HOST_HTU.to_string()];
    let caller = Caller {
        user_id: SUBJECT,
        client_id: Some("ellmgate-tui"),
        issuer: Some(IssuerKind::Local),
        exempt_principal: false,
    };
    let target = Target {
        method: "POST",
        htu: HTU,
        query: None,
        alternates: Alternates::Listed(&alternates),
        bearer: Some(BEARER),
    };
    for (headers_case, outcome) in [
        (
            signed(Signer::Announced, FRESH),
            Outcome::UnknownSignerAdmitted,
        ),
        (moved(Signer::Pinned, FRESH), Outcome::HtuMismatchAdmitted),
    ] {
        let verdict = evaluate(
            &harness.deps,
            &headers(&header_values(&keys, headers_case)),
            &caller,
            &target,
            &DevicePolicy::off(),
            NOW,
        )
        .await;
        assert_eq!(verdict.refusal, None, "{verdict:?}");
        assert_eq!(verdict.outcome, outcome, "{verdict:?}");
    }
}

#[tokio::test]
async fn an_expired_certificate_for_another_user_never_attributes_that_users_device() {
    let later = NOW + 3600 + 600;
    for mode in [None, Some(PolicyMode::Enforce), Some(PolicyMode::Report)] {
        let keys = keys();
        let harness = harness_for(&keys, Fault::None);
        let alternates: Vec<String> = Vec::new();
        let caller = Caller {
            user_id: SUBJECT,
            client_id: Some("ellmgate-tui"),
            issuer: Some(IssuerKind::Local),
            exempt_principal: false,
        };
        let target = Target {
            method: "POST",
            htu: HTU,
            query: None,
            alternates: Alternates::Listed(&alternates),
            bearer: Some(BEARER),
        };
        let policy = mode.map_or_else(DevicePolicy::off, policy);
        let foreign = cert(
            &keys.pinned,
            &keys.device,
            &CertSpec {
                subject: OTHER_SUBJECT,
                ..CertSpec::default()
            },
        );
        for (at, index) in [(NOW, 1u8), (later, 2u8)] {
            let values = DeviceHeaderValues {
                cert: Some(foreign.clone()),
                assertion: Some(
                    keys.device
                        .assertion("POST", HTU, BEARER, at, &nonce(index)),
                ),
            };
            let verdict = evaluate(
                &harness.deps,
                &headers(&values),
                &caller,
                &target,
                &policy,
                at,
            )
            .await;
            assert_eq!(
                verdict.refusal,
                Some(DeviceRefusal::AssertionInvalid),
                "{verdict:?}"
            );
            assert_eq!(verdict.device, None, "{mode:?} at {at}: {verdict:?}");
        }
    }
}

#[test]
fn only_a_reason_the_console_accepts_as_would_refuse_is_audited_as_one() {
    use gateway_core::device_refusal::DeviceRefusalOutcome;
    for reason in [
        DeviceRefusalReason::UnknownSigner,
        DeviceRefusalReason::HtuMismatch,
        DeviceRefusalReason::NoDevice,
    ] {
        assert_eq!(
            super::audited_outcome(&Verdict::would_refuse(reason, None)),
            Some((DeviceRefusalOutcome::WouldRefuse, reason))
        );
    }
    assert_eq!(
        super::audited_outcome(&Verdict::would_refuse(DeviceRefusalReason::Revoked, None)),
        None
    );
}
