use super::*;

#[tokio::test]
async fn report_mode_admits_what_enforce_would_refuse_and_names_the_reason() {
    let (signer, device, harness) = setup();
    would_refuse(
        &Request::absent().reporting().run(&harness).await,
        DeviceRefusalReason::NoDevice,
    );
    for (index, binding, reason) in [
        (
            140u8,
            Binding::Asserted,
            Some(DeviceRefusalReason::Asserted),
        ),
        (
            141,
            Binding::MachineAttested(NOW - 25 * 3600),
            Some(DeviceRefusalReason::AttestationStale),
        ),
        (142, Binding::MachineAttested(NOW - 3600), None),
        (143, Binding::UserEnrollment, None),
    ] {
        let spec = CertSpec {
            binding,
            ..CertSpec::default()
        };
        let verdict = Request::signed(&signer, &device, &spec, index)
            .reporting()
            .run(&harness)
            .await;
        match reason {
            Some(reason) => {
                would_refuse(&verdict, reason);
                assert_eq!(
                    verdict.device.map(|ids| ids.enrollment_id.to_string()),
                    Some(ENROLLMENT.to_string())
                );
            }
            None => admitted(&verdict, Outcome::Verified),
        }
    }
}

#[tokio::test]
async fn report_mode_admits_exempt_browsers_as_exempt() {
    let (_, _, harness) = setup();
    let mut exempt = Request::absent().reporting();
    exempt.caller = caller(Some("ellmgate-webui"));
    admitted(&exempt.run(&harness).await, Outcome::ExemptClient);
}

#[tokio::test]
async fn report_mode_treats_a_missing_console_anchor_as_off_does() {
    let (signer, device, _) = setup();
    admitted(
        &Request::signed(&signer, &device, &CertSpec::default(), 152)
            .reporting()
            .run(&crate::device_assertion::test_support::harness(None))
            .await,
        Outcome::Unverifiable,
    );
}

#[tokio::test]
async fn report_mode_still_refuses_forged_replayed_and_revoked_devices() {
    let (signer, device, harness) = setup();
    let forged = Request::with(
        cert(&signer, &device, &CertSpec::default()),
        Device::new(4).assertion("POST", HTU, BEARER, NOW, &nonce(160)),
    )
    .reporting();
    refused(
        &forged.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::BadSignature),
    );
    let replayed = Request::signed(&signer, &device, &CertSpec::default(), 161).reporting();
    admitted(&replayed.run(&harness).await, Outcome::Verified);
    refused(
        &replayed.run(&harness).await,
        DeviceRefusal::AssertionInvalid,
        Some(DeviceRefusalReason::Replayed),
    );
    harness.revocations.apply(
        &[RevokedEntry::user_key(
            ENROLLMENT,
            &device.thumbprint,
            NOW - 30,
        )],
        NOW,
    );
    refused(
        &Request::signed(&signer, &device, &CertSpec::default(), 162)
            .reporting()
            .run(&harness)
            .await,
        DeviceRefusal::Revoked,
        Some(DeviceRefusalReason::Revoked),
    );
}
