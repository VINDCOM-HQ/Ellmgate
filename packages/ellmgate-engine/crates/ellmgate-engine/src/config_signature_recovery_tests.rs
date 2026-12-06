use super::*;

const RECOVERY_VECTORS: &str = include_str!(
    "../../../../platform-core/src/security/config-signature-fixtures/recovery-vectors.json"
);

struct Vectors {
    raw: Value,
}

impl Vectors {
    fn load() -> Self {
        Self {
            raw: serde_json::from_str(RECOVERY_VECTORS).expect("recovery vectors parse"),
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

    fn link(&self, name: &str) -> Link {
        serde_json::from_value(self.raw["links"][name].clone()).expect("link vector")
    }

    fn optional_key(&self, value: &Value) -> Option<PublicKey> {
        value.as_str().map(|name| self.key(name))
    }

    fn anchor(&self, spec: &Value) -> TrustAnchor {
        let keys: Vec<PublicKey> = spec["keys"]
            .as_array()
            .expect("anchor keys")
            .iter()
            .map(|name| self.key(name.as_str().expect("key name")))
            .collect();
        TrustAnchor {
            deployment_id: spec["deploymentId"].as_str().map(str::to_string),
            keys: keys.clone(),
            recovery: self.optional_key(&spec["recovery"]),
            ..TrustAnchor::from_key(keys[0].clone())
        }
    }

    fn verify(&self, header: &str, anchor: &TrustAnchor) -> Result<Verified, Failure> {
        let header = self.text(&["headers", header]);
        let body = self.text(&["configBody"]);
        let nonce = self.text(&["nonce"]);
        let user = self.text(&["userId"]);
        verify(&VerifyInput {
            header: Some(&header),
            raw_body: &body,
            typ: Typ::Config,
            anchor: Some(anchor),
            first_use_key: None,
            expected_nonce: Some(&nonce),
            expected_user_id: Some(&user),
            expected_deployment: None,
            now_seconds: self.raw["iat"].as_u64().expect("iat") + 10,
        })
    }
}

fn expected_failure(reason: &str) -> Failure {
    match reason {
        "unknown-key" => Failure::UnknownKey,
        "tenant-mismatch" => Failure::DeploymentMismatch,
        other => panic!("unmapped fixture reason {other}"),
    }
}

#[test]
fn every_recovery_vector_case_gives_the_expected_anchor_or_failure() {
    let vectors = Vectors::load();
    let cases = vectors.raw["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 16);
    for case in cases {
        let name = case["name"].as_str().expect("name");
        let anchor = vectors.anchor(&case["anchor"]);
        let result = vectors.verify(case["header"].as_str().expect("header"), &anchor);
        let expect = &case["expect"];
        if expect["ok"].as_bool() == Some(true) {
            let verified = result.unwrap_or_else(|failure| panic!("{name}: {failure:?}"));
            let keys: Vec<PublicKey> = expect["anchorKeys"]
                .as_array()
                .expect("expected keys")
                .iter()
                .map(|key| vectors.key(key.as_str().expect("key name")))
                .collect();
            assert_eq!(verified.anchor.keys, keys, "{name}");
            assert_eq!(
                verified.anchor.recovery,
                vectors.optional_key(&expect["anchorRecovery"]),
                "{name}"
            );
        } else {
            let reason = expect["reason"].as_str().expect("reason");
            assert_eq!(result.err(), Some(expected_failure(reason)), "{name}");
        }
    }
}

#[test]
fn the_frozen_link_messages_match_the_recovery_domains() {
    let vectors = Vectors::load();
    let deployment = vectors.text(&["deploymentId"]);
    assert_eq!(
        domain_link_message(
            RECOVERY_LINK_DOMAIN,
            &deployment,
            &vectors.link("recoveryEndorsement")
        ),
        vectors.text(&["messages", "recoveryEndorsement"])
    );
    assert_eq!(
        domain_link_message(
            RECOVERY_ROTATION_DOMAIN,
            &deployment,
            &vectors.link("recoveryRotation")
        ),
        vectors.text(&["messages", "recoveryRotation"])
    );
    assert_eq!(
        vectors.text(&["domains", "recoveryEndorsement"]),
        RECOVERY_LINK_DOMAIN
    );
    assert_eq!(
        vectors.text(&["domains", "recoveryRotation"]),
        RECOVERY_ROTATION_DOMAIN
    );
    assert_eq!(vectors.text(&["domains", "configLink"]), LINK_DOMAIN);
}

#[test]
fn the_recovery_key_is_never_added_as_a_signer_even_through_a_config_link() {
    let vectors = Vectors::load();
    let deployment = vectors.text(&["deploymentId"]);
    let recovery = vectors.key("recovery");
    let old = vectors.key("oldSigning");
    let smuggled = Link {
        kid: recovery.kid.clone(),
        public_key: recovery.public_key.clone(),
        endorsed_by: old.kid.clone(),
        sig: "A".repeat(86),
    };
    let trusted = BTreeMap::from([(old.kid.clone(), old.public_key.clone())]);
    let extended = extend_trust(&deployment, trusted, &[smuggled], Some(&recovery));
    assert!(!extended.contains_key(&recovery.kid));
    let endorsement = vectors.link("recoveryEndorsement");
    let trusted = BTreeMap::from([(old.kid.clone(), old.public_key.clone())]);
    let extended = extend_trust(
        &deployment,
        trusted,
        std::slice::from_ref(&endorsement),
        Some(&recovery),
    );
    assert_eq!(
        extended.get(&endorsement.kid),
        Some(&endorsement.public_key)
    );
    assert!(!extended.contains_key(&recovery.kid));
}

fn envelope_with_recovery(recovery: Value) -> Option<Envelope> {
    let vectors = Vectors::load();
    let header = vectors.text(&["headers", "oldConfigAnnouncingRecovery"]);
    let encoded = header.split('.').next().expect("encoded");
    let mut envelope: Value =
        serde_json::from_slice(&b64url_decode(encoded).expect("envelope bytes")).expect("json");
    envelope["recovery"] = recovery;
    decode_envelope(&b64url_encode(envelope.to_string().as_bytes()))
}

#[test]
fn a_recovery_announcement_must_carry_both_or_neither_rotation_fields() {
    let vectors = Vectors::load();
    let rotation = vectors.link("recoveryRotation");
    let announced = |extra: Value| {
        let mut base = serde_json::json!({
            "kid": rotation.kid,
            "publicKey": rotation.public_key,
        });
        if let (Some(target), Some(fields)) = (base.as_object_mut(), extra.as_object()) {
            target.extend(fields.clone());
        }
        envelope_with_recovery(base)
    };
    assert!(announced(serde_json::json!({})).is_some());
    assert!(
        announced(serde_json::json!({ "endorsedBy": rotation.endorsed_by, "sig": rotation.sig }))
            .is_some()
    );
    assert!(announced(serde_json::json!({ "endorsedBy": rotation.endorsed_by })).is_none());
    assert!(announced(serde_json::json!({ "sig": rotation.sig })).is_none());
    assert!(announced(serde_json::json!({ "extra": true })).is_none());
    assert!(announced(serde_json::json!({ "kid": "not-a-kid" })).is_none());
}

#[test]
fn an_announced_recovery_key_whose_kid_is_not_derived_from_it_is_never_learned() {
    let vectors = Vectors::load();
    let recovery = vectors.key("recovery");
    let rotated = vectors.key("rotatedRecovery");
    let forged = RecoveryAnnouncement {
        kid: rotated.kid.clone(),
        public_key: recovery.public_key.clone(),
        endorsed_by: None,
        sig: None,
    };
    let deployment = vectors.text(&["deploymentId"]);
    assert_eq!(next_recovery(&deployment, None, Some(&forged), &[]), None);
    let genuine = RecoveryAnnouncement {
        kid: recovery.kid.clone(),
        public_key: recovery.public_key.clone(),
        endorsed_by: None,
        sig: None,
    };
    assert_eq!(
        next_recovery(&deployment, None, Some(&genuine), &[]),
        Some(recovery.clone())
    );
    assert_eq!(
        next_recovery(&deployment, Some(&recovery), None, &[]),
        Some(recovery)
    );
    assert_eq!(next_recovery(&deployment, None, None, &[]), None);
}

#[test]
fn a_rotation_link_is_bound_to_the_deployment_and_the_rotation_domain() {
    let vectors = Vectors::load();
    let recovery = vectors.key("recovery");
    let link = vectors.link("recoveryRotation");
    let announced = RecoveryAnnouncement {
        kid: link.kid.clone(),
        public_key: link.public_key.clone(),
        endorsed_by: Some(link.endorsed_by.clone()),
        sig: Some(link.sig.clone()),
    };
    let deployment = vectors.text(&["deploymentId"]);
    let foreign = vectors.text(&["foreignDeploymentId"]);
    assert_eq!(
        next_recovery(&deployment, Some(&recovery), Some(&announced), &[]),
        Some(vectors.key("rotatedRecovery"))
    );
    assert_eq!(
        next_recovery(&foreign, Some(&recovery), Some(&announced), &[]),
        Some(recovery.clone())
    );
    let endorsement = vectors.link("recoveryEndorsement");
    let wrong_domain = RecoveryAnnouncement {
        kid: endorsement.kid.clone(),
        public_key: endorsement.public_key.clone(),
        endorsed_by: Some(endorsement.endorsed_by.clone()),
        sig: Some(endorsement.sig.clone()),
    };
    assert_eq!(
        next_recovery(&deployment, Some(&recovery), Some(&wrong_domain), &[]),
        Some(recovery)
    );
}
