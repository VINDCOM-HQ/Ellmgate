use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

pub struct TrustSigner {
    key: ed25519_dalek::SigningKey,
    pub kid: String,
    pub public_key: String,
}

impl TrustSigner {
    pub fn new(seed: u8) -> Self {
        use sha2::Digest as _;
        let key = ed25519_dalek::SigningKey::from_bytes(&[seed; 32]);
        let raw = key.verifying_key().to_bytes();
        let public_key = URL_SAFE_NO_PAD.encode(raw);
        let digest = sha2::Sha256::digest(raw);
        let kid = format!("k1_{}", URL_SAFE_NO_PAD.encode(&digest[..12]));
        Self {
            key,
            kid,
            public_key,
        }
    }

    pub fn pin(&self) -> String {
        format!("{}:{}", self.kid, self.public_key)
    }

    pub fn sign(&self, raw_body: &str, version: &str, iat: u64) -> String {
        self.sign_envelope(raw_body, version, iat, json!({}))
    }

    pub fn sign_envelope(
        &self,
        raw_body: &str,
        version: &str,
        iat: u64,
        overrides: Value,
    ) -> String {
        use ed25519_dalek::Signer as _;
        use sha2::Digest as _;
        let mut envelope = json!({
            "v": 2,
            "alg": "Ed25519",
            "typ": "gateway_trust",
            "kid": self.kid,
            "tenantId": "deployment-tenant",
            "userId": "gateway",
            "version": version,
            "iat": iat,
            "exp": iat + 300,
            "bodySha256": hex::encode(sha2::Sha256::digest(raw_body.as_bytes())),
        });
        if let (Some(target), Some(extra)) = (envelope.as_object_mut(), overrides.as_object()) {
            for (key, value) in extra {
                target.insert(key.clone(), value.clone());
            }
        }
        let encoded = URL_SAFE_NO_PAD.encode(envelope.to_string());
        let signature = URL_SAFE_NO_PAD.encode(self.key.sign(encoded.as_bytes()).to_bytes());
        format!("{encoded}.{signature}")
    }

    pub fn endorse(&self, subject: &TrustSigner, tenant_id: &str) -> Value {
        use ed25519_dalek::Signer as _;
        let message = [
            "ellmgate.config-key-link.v1",
            tenant_id,
            &subject.kid,
            &subject.public_key,
            &self.kid,
        ]
        .join("\n");
        json!({
            "kid": subject.kid,
            "publicKey": subject.public_key,
            "endorsedBy": self.kid,
            "sig": URL_SAFE_NO_PAD.encode(self.key.sign(message.as_bytes()).to_bytes()),
        })
    }
}
