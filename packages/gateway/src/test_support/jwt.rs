use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::SigningKey;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use serde_json::{Value, json};

use crate::auth::{IdentityClaimConfig, JwtVerifier};
use crate::extensions::BotDelegation;
use crate::trusted_issuers::registry::{TrustedIssuer, TrustedIssuerSet};

pub const CONSOLE_ISSUER: &str = "https://console.example.com";
pub const TENANT: &str = "11111111-2222-4333-8444-555555555555";
pub const GATEWAY_AUDIENCE: &str = "ellmgate-gateway";

const PKCS8_ED25519_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

pub struct TestSigner {
    kid: String,
    der: Vec<u8>,
    jwk: Value,
}

impl TestSigner {
    #[must_use]
    pub fn new(kid: &str) -> Self {
        let seed: [u8; 32] = rand::random();
        let public = SigningKey::from_bytes(&seed).verifying_key().to_bytes();
        let der = PKCS8_ED25519_PREFIX
            .iter()
            .chain(seed.iter())
            .copied()
            .collect();
        Self {
            kid: kid.to_string(),
            der,
            jwk: json!({
                "kty": "OKP",
                "crv": "Ed25519",
                "x": URL_SAFE_NO_PAD.encode(public),
                "kid": kid,
                "alg": "EdDSA",
                "use": "sig",
            }),
        }
    }

    #[must_use]
    pub fn jwk(&self) -> &Value {
        &self.jwk
    }

    #[must_use]
    pub fn jwks(&self) -> Option<JwkSet> {
        serde_json::from_value(json!({ "keys": [self.jwk.clone()] })).ok()
    }

    #[must_use]
    pub fn mint(&self, claims: &Value) -> Option<String> {
        let mut header = Header::new(Algorithm::EdDSA);
        header.kid = Some(self.kid.clone());
        header.typ = Some(String::from("at+jwt"));
        encode(&header, claims, &EncodingKey::from_ed_der(&self.der)).ok()
    }
}

#[must_use]
pub fn identity(issuer: &str) -> Option<IdentityClaimConfig> {
    IdentityClaimConfig::new(None, None, Some(TENANT), Some(issuer)).ok()
}

#[must_use]
pub fn inline_entry(signer: &TestSigner) -> Option<TrustedIssuer> {
    Some(TrustedIssuer::inline(
        CONSOLE_ISSUER,
        vec![GATEWAY_AUDIENCE.to_string()],
        identity(CONSOLE_ISSUER)?,
        signer.jwks()?,
    ))
}

#[must_use]
pub fn console_entry(signer: &TestSigner) -> Option<TrustedIssuer> {
    inline_entry(signer).map(TrustedIssuer::as_console_issuer)
}

#[must_use]
pub fn remote_entry(issuer: &str, audience: &str, jwks_uri: &str) -> Option<TrustedIssuer> {
    Some(TrustedIssuer::remote(
        issuer,
        vec![audience.to_string()],
        identity(issuer)?,
        jwks_uri.to_string(),
    ))
}

pub fn verifier(
    entries: Vec<TrustedIssuer>,
    bot: Option<&'static dyn BotDelegation>,
) -> Result<JwtVerifier, reqwest::Error> {
    let verifier = JwtVerifier::managed()?.with_bot_delegation(bot);
    verifier.install(TrustedIssuerSet::new("rev-1", entries));
    Ok(verifier)
}
