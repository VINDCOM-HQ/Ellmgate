use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::*;

const URL: &str = "https://gw.example.com/api/v1/sessions/s1/turns?stream=1#frag";
const HTU: &str = "https://gw.example.com/api/v1/sessions/s1/turns";
const TOKEN: &str = "eyJ.access.token";

fn segment(proof: &str, index: usize) -> Value {
    let part = proof.split('.').nth(index).unwrap_or_default();
    let bytes = URL_SAFE_NO_PAD.decode(part).expect("base64url segment");
    serde_json::from_slice(&bytes).expect("json segment")
}

fn key() -> DeviceSigningKey {
    DeviceSigningKey::from_test_seed([31; 32])
}

#[test]
fn the_proof_is_an_rfc9449_shaped_eddsa_jwt_for_this_request_and_token() {
    let key = key();
    let proof = sign(
        &key,
        &ProofRequest {
            method: "post",
            url: URL,
            access_token: TOKEN,
            iat: 1_700_000_000,
            jti: "jti-1",
        },
    )
    .expect("proof");
    let header = segment(&proof, 0);
    assert_eq!(header["typ"], "dpop+jwt");
    assert_eq!(header["alg"], "EdDSA");
    assert_eq!(header["jwk"]["kty"], "OKP");
    assert_eq!(header["jwk"]["crv"], "Ed25519");
    assert_eq!(header["jwk"]["x"], key.public_key());
    assert!(header["jwk"].get("d").is_none());
    let claims = segment(&proof, 1);
    assert_eq!(claims["htm"], "POST");
    assert_eq!(claims["htu"], HTU);
    assert_eq!(claims["iat"], 1_700_000_000);
    assert_eq!(claims["jti"], "jti-1");
    assert_eq!(
        claims["ath"],
        URL_SAFE_NO_PAD.encode(Sha256::digest(TOKEN.as_bytes()))
    );
}

#[test]
fn the_proof_signature_verifies_against_the_embedded_key() {
    let key = key();
    let proof = sign(
        &key,
        &ProofRequest {
            method: "GET",
            url: HTU,
            access_token: TOKEN,
            iat: 1_700_000_000,
            jti: "jti-2",
        },
    )
    .expect("proof");
    let (input, signature) = proof.rsplit_once('.').expect("three segments");
    let public = URL_SAFE_NO_PAD
        .decode(key.public_key())
        .expect("public key");
    let verifying = VerifyingKey::from_bytes(&public.try_into().expect("32 bytes")).expect("key");
    let signature = URL_SAFE_NO_PAD.decode(signature).expect("signature");
    let signature = Signature::from_slice(&signature).expect("64 bytes");
    assert!(verifying.verify(input.as_bytes(), &signature).is_ok());
}

#[test]
fn no_proof_is_signed_for_an_empty_token_or_a_missing_jti() {
    let key = key();
    for (token, jti) in [("", "jti"), (TOKEN, "")] {
        assert!(
            sign(
                &key,
                &ProofRequest {
                    method: "POST",
                    url: HTU,
                    access_token: token,
                    iat: 1,
                    jti,
                },
            )
            .is_none()
        );
    }
}

#[test]
fn the_device_proof_key_is_created_once_and_then_reused() {
    let store = store().expect("store");
    let first = load_or_create(&store).expect("created");
    let second = load_or_create(&store).expect("reloaded");
    assert_eq!(first.public_key(), second.public_key());
}

#[test]
fn every_call_signs_a_fresh_proof_header_value() {
    let first = proof("POST", HTU, TOKEN).expect("first");
    let second = proof("POST", HTU, TOKEN).expect("second");
    assert_ne!(segment(&first, 1)["jti"], segment(&second, 1)["jti"]);
    assert_eq!(segment(&first, 0)["jwk"], segment(&second, 0)["jwk"]);
}
