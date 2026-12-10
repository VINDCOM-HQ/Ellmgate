use super::*;

const VECTORS: &str =
    include_str!("../../../../platform-core/src/security/config-signature-fixtures/vectors.json");

struct Vectors {
    raw: Value,
}

impl Vectors {
    fn load() -> Self {
        Self {
            raw: serde_json::from_str(VECTORS).expect("vectors parse"),
        }
    }

    fn text(&self, path: &[&str]) -> String {
        let mut value = &self.raw;
        for segment in path {
            value = &value[*segment];
        }
        value.as_str().expect("string vector").to_string()
    }

    fn key(&self, name: &str) -> PublicKey {
        serde_json::from_value(self.raw["keys"][name].clone()).expect("key vector")
    }

    fn iat(&self) -> u64 {
        self.raw["iat"].as_u64().expect("iat")
    }

    fn header(&self, name: &str) -> String {
        self.text(&["headers", name])
    }

    fn anchor(&self, keys: &[&str]) -> TrustAnchor {
        TrustAnchor {
            deployment_id: Some(self.text(&["tenantId"])),
            keys: keys.iter().map(|name| self.key(name)).collect(),
            ..TrustAnchor::from_key(self.key(keys[0]))
        }
    }
}

fn config_input<'a>(
    vectors: &'a Vectors,
    header: &'a str,
    body: &'a str,
    anchor: Option<&'a TrustAnchor>,
    nonce: &'a str,
    user: &'a str,
) -> VerifyInput<'a> {
    VerifyInput {
        header: Some(header),
        raw_body: body,
        typ: Typ::Config,
        anchor,
        first_use_key: None,
        expected_nonce: Some(nonce),
        expected_user_id: Some(user),
        expected_deployment: None,
        now_seconds: vectors.iat() + 10,
    }
}

#[test]
fn a_config_signed_by_the_pinned_key_verifies() {
    let vectors = Vectors::load();
    let header = vectors.header("config");
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let verified = verify(&config_input(
        &vectors,
        &header,
        &body,
        Some(&anchor),
        &nonce,
        &user,
    ))
    .expect("verifies");
    assert_eq!(verified.envelope.kid, vectors.key("k1").kid);
    assert_eq!(verified.anchor.user_id.as_deref(), Some(user.as_str()));
    assert!(!verified.pinned_now);
}

#[test]
fn a_forged_config_signed_by_any_other_key_is_rejected() {
    let vectors = Vectors::load();
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let forged = vectors.header("forged");
    let impostor = vectors.header("forgedClaimingK1");
    assert_eq!(
        verify(&config_input(
            &vectors,
            &forged,
            &body,
            Some(&anchor),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::UnknownKey)
    );
    assert_eq!(
        verify(&config_input(
            &vectors,
            &impostor,
            &body,
            Some(&anchor),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::BadSignature)
    );
}

#[test]
fn a_body_supplied_key_is_ignored_once_pinned() {
    let vectors = Vectors::load();
    let body = vectors.text(&["bootstrapBody"]);
    let anchor = vectors.anchor(&["k2"]);
    let header = vectors.header("bootstrap");
    let body_key = vectors.key("k1");
    let input = VerifyInput {
        header: Some(&header),
        raw_body: &body,
        typ: Typ::Bootstrap,
        anchor: Some(&anchor),
        first_use_key: Some(&body_key),
        expected_nonce: None,
        expected_user_id: None,
        expected_deployment: None,
        now_seconds: vectors.iat() + 10,
    };
    assert_eq!(verify(&input).err(), Some(Failure::UnknownKey));
}

#[test]
fn first_use_pins_the_bootstrap_signer_only_for_bootstrap() {
    let vectors = Vectors::load();
    let body = vectors.text(&["bootstrapBody"]);
    let header = vectors.header("bootstrap");
    let nonce = vectors.text(&["nonce"]);
    let body_key = vectors.key("k1");
    let input = VerifyInput {
        header: Some(&header),
        raw_body: &body,
        typ: Typ::Bootstrap,
        anchor: None,
        first_use_key: Some(&body_key),
        expected_nonce: Some(&nonce),
        expected_user_id: None,
        expected_deployment: None,
        now_seconds: vectors.iat() + 10,
    };
    let verified = verify(&input).expect("first use");
    assert!(verified.pinned_now);
    assert_eq!(verified.anchor.keys, vec![body_key.clone()]);
    assert_eq!(verified.anchor.v, crate::enrollment::anchor::ANCHOR_VERSION);
    assert_eq!(
        verified.anchor.deployment_id.as_deref(),
        Some(vectors.text(&["tenantId"]).as_str())
    );
    assert_eq!(verified.anchor.issued_at, vectors.iat());

    let expected = vectors.text(&["tenantId"]);
    let bound = verify(&VerifyInput {
        expected_deployment: Some(&expected),
        ..input
    });
    assert!(bound.is_ok());
    assert_eq!(
        verify(&VerifyInput {
            expected_deployment: Some("99999999-9999-4999-8999-999999999999"),
            ..input
        })
        .err(),
        Some(Failure::DeploymentMismatch)
    );

    let config_header = vectors.header("config");
    let config_body = vectors.text(&["configBody"]);
    let user = vectors.text(&["userId"]);
    let mut config = config_input(&vectors, &config_header, &config_body, None, &nonce, &user);
    config.first_use_key = Some(&body_key);
    assert_eq!(verify(&config).err(), Some(Failure::NoTrustAnchor));
}

#[test]
fn first_use_refuses_a_key_id_that_does_not_match_its_bytes() {
    let vectors = Vectors::load();
    let body = vectors.text(&["bootstrapBody"]);
    let header = vectors.header("bootstrap");
    let mismatched = PublicKey {
        kid: vectors.key("k2").kid,
        public_key: vectors.key("k1").public_key,
    };
    let input = VerifyInput {
        header: Some(&header),
        raw_body: &body,
        typ: Typ::Bootstrap,
        anchor: None,
        first_use_key: Some(&mismatched),
        expected_nonce: None,
        expected_user_id: None,
        expected_deployment: None,
        now_seconds: vectors.iat() + 10,
    };
    assert_eq!(verify(&input).err(), Some(Failure::NoTrustAnchor));
}

#[test]
fn expiry_and_future_dating_are_rejected_outside_the_skew() {
    let vectors = Vectors::load();
    let header = vectors.header("config");
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let mut input = config_input(&vectors, &header, &body, Some(&anchor), &nonce, &user);
    input.now_seconds = vectors.iat() + 300 + 120 + 1;
    assert_eq!(verify(&input).err(), Some(Failure::Expired));
    input.now_seconds = vectors.iat() + 300 + 120;
    assert!(verify(&input).is_ok());
    input.now_seconds = vectors.iat() - 121;
    assert_eq!(verify(&input).err(), Some(Failure::NotYetValid));
}

#[test]
fn replay_to_another_user_or_request_is_rejected() {
    let vectors = Vectors::load();
    let header = vectors.header("config");
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let other_user = "33333333-3333-4333-8333-333333333333";
    assert_eq!(
        verify(&config_input(
            &vectors,
            &header,
            &body,
            Some(&anchor),
            &nonce,
            other_user
        ))
        .err(),
        Some(Failure::UserMismatch)
    );
    let other_nonce = new_nonce().expect("nonce");
    assert_eq!(
        verify(&config_input(
            &vectors,
            &header,
            &body,
            Some(&anchor),
            &other_nonce,
            &user
        ))
        .err(),
        Some(Failure::NonceMismatch)
    );
}

#[test]
fn tampered_bodies_wrong_types_and_foreign_tenants_are_rejected() {
    let vectors = Vectors::load();
    let header = vectors.header("config");
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let tampered = body.replacen("[]", "[\"x\"]", 1);
    assert_eq!(
        verify(&config_input(
            &vectors,
            &header,
            &tampered,
            Some(&anchor),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::BodyMismatch)
    );
    let bootstrap = vectors.header("bootstrap");
    assert_eq!(
        verify(&config_input(
            &vectors,
            &bootstrap,
            &body,
            Some(&anchor),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::WrongType)
    );
    let foreign = TrustAnchor {
        deployment_id: Some("99999999-9999-4999-8999-999999999999".into()),
        ..anchor.clone()
    };
    assert_eq!(
        verify(&config_input(
            &vectors,
            &header,
            &body,
            Some(&foreign),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::DeploymentMismatch)
    );
    assert_eq!(
        verify(&VerifyInput {
            header: None,
            ..config_input(&vectors, &header, &body, Some(&anchor), &nonce, &user)
        })
        .err(),
        Some(Failure::MalformedHeader)
    );
}

#[test]
fn rotation_via_the_announced_next_key() {
    let vectors = Vectors::load();
    let header = vectors.header("bootstrapWithNext");
    let body = vectors.text(&["bootstrapBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let input = VerifyInput {
        header: Some(&header),
        raw_body: &body,
        typ: Typ::Bootstrap,
        anchor: Some(&anchor),
        first_use_key: None,
        expected_nonce: None,
        expected_user_id: None,
        expected_deployment: None,
        now_seconds: vectors.iat() + 10,
    };
    let verified = verify(&input).expect("next announced");
    assert_eq!(
        verified.anchor.keys,
        vec![vectors.key("k1"), vectors.key("k2")]
    );

    let rotated = vectors.header("rotated");
    let config_body = vectors.text(&["configBody"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let learned = verified.anchor.clone();
    assert!(
        verify(&config_input(
            &vectors,
            &rotated,
            &config_body,
            Some(&learned),
            &nonce,
            &user
        ))
        .is_ok()
    );
}

#[test]
fn rotation_via_the_endorsement_chain() {
    let vectors = Vectors::load();
    let rotated = vectors.header("rotated");
    let body = vectors.text(&["configBody"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let old = vectors.anchor(&["k1"]);
    let verified = verify(&config_input(
        &vectors,
        &rotated,
        &body,
        Some(&old),
        &nonce,
        &user,
    ))
    .expect("chain");
    assert_eq!(verified.anchor.keys, vec![vectors.key("k2")]);
    let unrelated = vectors.anchor(&["k3"]);
    assert_eq!(
        verify(&config_input(
            &vectors,
            &rotated,
            &body,
            Some(&unrelated),
            &nonce,
            &user
        ))
        .err(),
        Some(Failure::UnknownKey)
    );
}

#[test]
fn kid_derivation_and_pinned_key_parsing_match_typescript() {
    let vectors = Vectors::load();
    for name in ["k1", "k2", "k3"] {
        let key = vectors.key(name);
        assert_eq!(
            derive_kid(&key.public_key).as_deref(),
            Some(key.kid.as_str())
        );
        assert_eq!(
            parse_pinned_key(&format!("{}:{}", key.kid, key.public_key)),
            Some(key.clone())
        );
        assert_eq!(
            parse_pinned_key(&serde_json::to_string(&key).expect("json")),
            Some(key)
        );
    }
    assert_eq!(parse_pinned_key("not-a-key"), None);
}

#[test]
fn a_deployment_mismatch_names_the_remedy_and_differs_from_a_body_inconsistency() {
    assert!(
        Failure::DeploymentMismatch
            .message()
            .contains("enrolled to a different Ellmgate deployment")
    );
    assert!(Failure::TenantMismatch.message().contains("its signature"));
    assert_ne!(
        Failure::DeploymentMismatch.message(),
        Failure::TenantMismatch.message()
    );
}

#[test]
fn the_signature_covers_the_policy_block_settings_and_a_rule_on_block() {
    let vectors = Vectors::load();
    let header = vectors.header("config");
    let body = vectors.text(&["configBody"]);
    let anchor = vectors.anchor(&["k1"]);
    let nonce = vectors.text(&["nonce"]);
    let user = vectors.text(&["userId"]);
    let insert = |fields: &str| match body.rfind('}') {
        Some(end) => format!("{},{fields}}}", &body[..end]),
        None => body.clone(),
    };
    let tampered = [
        insert(
            r#""policyBlock":{"default":"continue","allowPolicyOverride":true,"perTurnLimit":10,"perSessionLimit":10}"#,
        ),
        insert(
            r#""toolPermissions":[{"permission":"capability:file_delete","pattern":"*","action":"deny","onBlock":"continue"}]"#,
        ),
    ];
    for changed in tampered {
        assert_ne!(changed, body);
        assert_eq!(
            verify(&config_input(
                &vectors,
                &header,
                &changed,
                Some(&anchor),
                &nonce,
                &user
            ))
            .err(),
            Some(Failure::BodyMismatch),
            "{changed}"
        );
    }
}
