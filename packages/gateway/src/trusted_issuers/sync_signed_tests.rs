use super::*;

const TRUST_PATH: &str = "/internal/v1/gateway/trusted-issuers";

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs()
}

async fn pinned_source(signer: &TrustSigner) -> (HttpTrustedIssuerSource, Fixture) {
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let anchor = parse_anchor(&signer.pin()).expect("pin");
    let source = HttpTrustedIssuerSource::new(
        &base,
        secrecy::SecretString::from("service-token-value"),
        TrustVerification::Pinned(anchor),
    )
    .expect("source");
    (source, fixture)
}

fn trust_body(seed: char) -> String {
    document(
        revision(seed),
        vec![local_issuer(&test_key("local-1").jwk, None)],
    )
    .to_string()
}

#[tokio::test]
async fn a_pinned_gateway_accepts_a_document_signed_by_the_console() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let body = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &body,
            &signer.sign(&body, &revision('a'), unix_now()),
        )
        .await;
    assert_eq!(
        source.fetch().await.expect("fetched").revision,
        revision('a')
    );
}

#[tokio::test]
async fn a_pinned_gateway_refuses_unsigned_and_foreign_signed_documents() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    fixture
        .set(
            TRUST_PATH,
            StatusCode::OK,
            serde_json::from_str(&trust_body('a')).expect("json"),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));

    let stranger = TrustSigner::new(9);
    let body = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &body,
            &stranger.sign(&body, &revision('a'), unix_now()),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn a_signature_must_name_the_revision_it_signs() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let body = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &body,
            &signer.sign(&body, &revision('b'), unix_now()),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn a_tampered_document_is_refused() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let signed = trust_body('a');
    let header = signer.sign(&signed, &revision('a'), unix_now());
    let tampered = signed.replace("ellmgate-gateway", "attacker-audience");
    fixture.set_signed(TRUST_PATH, &tampered, &header).await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn an_older_document_cannot_be_replayed_after_a_newer_one() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let newer = trust_body('b');
    fixture
        .set_signed(
            TRUST_PATH,
            &newer,
            &signer.sign(&newer, &revision('b'), unix_now() - 10),
        )
        .await;
    source.fetch().await.expect("newer");

    let older = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &older,
            &signer.sign(&older, &revision('a'), unix_now() - 100),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn a_signature_for_another_principal_or_with_a_nonce_is_refused() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let body = trust_body('a');
    for overrides in [
        json!({ "userId": "someone-else" }),
        json!({ "typ": "config" }),
        json!({ "nonce": "AAAAAAAAAAAAAAAAAAAAAAAA" }),
    ] {
        let header = signer.sign_envelope(&body, &revision('a'), unix_now(), overrides.clone());
        fixture.set_signed(TRUST_PATH, &body, &header).await;
        assert!(
            matches!(source.fetch().await, Err(TrustSyncError::Unverified(_))),
            "accepted {overrides}"
        );
    }
}

#[tokio::test]
async fn the_first_accepted_tenant_is_locked_in_even_with_a_tenantless_pin() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let body = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &body,
            &signer.sign(&body, &revision('a'), unix_now()),
        )
        .await;
    source.fetch().await.expect("first");

    let foreign = trust_body('b');
    let header = signer.sign_envelope(
        &foreign,
        &revision('b'),
        unix_now(),
        json!({ "tenantId": "foreign-tenant" }),
    );
    fixture.set_signed(TRUST_PATH, &foreign, &header).await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn two_documents_signed_in_the_same_second_cannot_roll_back() {
    let signer = TrustSigner::new(7);
    let (source, fixture) = pinned_source(&signer).await;
    let iat = unix_now();
    let newer = trust_body('b');
    fixture
        .set_signed(
            TRUST_PATH,
            &newer,
            &signer.sign(&newer, &revision('b'), iat),
        )
        .await;
    source.fetch().await.expect("newer");
    source
        .fetch()
        .await
        .expect("the same document again is fine");

    let older = trust_body('a');
    fixture
        .set_signed(
            TRUST_PATH,
            &older,
            &signer.sign(&older, &revision('a'), iat),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}

#[tokio::test]
async fn a_pinned_gateway_follows_the_console_through_two_key_rotations() {
    let first = TrustSigner::new(7);
    let second = TrustSigner::new(8);
    let third = TrustSigner::new(9);
    let (source, fixture) = pinned_source(&first).await;
    let tenant = "deployment-tenant";
    let link_two = first.endorse(&second, tenant);
    let link_three = second.endorse(&third, tenant);

    let body = trust_body('a');
    let header = second.sign_envelope(
        &body,
        &revision('a'),
        unix_now() - 20,
        json!({ "chain": [link_two.clone()] }),
    );
    fixture.set_signed(TRUST_PATH, &body, &header).await;
    source.fetch().await.expect("signed by the second key");

    let body = trust_body('b');
    let header = third.sign_envelope(
        &body,
        &revision('b'),
        unix_now() - 10,
        json!({ "chain": [link_two, link_three] }),
    );
    fixture.set_signed(TRUST_PATH, &body, &header).await;
    assert_eq!(source.fetch().await.expect("third").revision, revision('b'));
}

#[tokio::test]
async fn a_key_endorsed_by_an_untrusted_key_is_not_trusted() {
    let pinned = TrustSigner::new(7);
    let stranger = TrustSigner::new(8);
    let impostor = TrustSigner::new(9);
    let (source, fixture) = pinned_source(&pinned).await;
    let forged_link = stranger.endorse(&impostor, "deployment-tenant");
    let body = trust_body('a');
    let header = impostor.sign_envelope(
        &body,
        &revision('a'),
        unix_now(),
        json!({ "chain": [forged_link] }),
    );
    fixture.set_signed(TRUST_PATH, &body, &header).await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unverified(_))
    ));
}
