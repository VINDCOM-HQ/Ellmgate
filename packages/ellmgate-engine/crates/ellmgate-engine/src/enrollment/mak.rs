#[cfg(any(test, feature = "testing"))]
use p256::ecdsa::Signature;
#[cfg(test)]
use p256::ecdsa::SigningKey;
use p256::ecdsa::VerifyingKey;
#[cfg(test)]
use p256::ecdsa::signature::Signer;
#[cfg(any(test, feature = "testing"))]
use p256::ecdsa::signature::Verifier;
use sha2::{Digest, Sha256};

use super::schema::protocol::{decode_fixed, encode};
#[cfg(test)]
use super::schema::user_key::MakPublicKey;

pub(in crate::enrollment) const COORDINATE_BYTES: usize = 32;
pub(in crate::enrollment) const SIGNATURE_BYTES: usize = 64;

fn coordinate(value: &str) -> Option<[u8; COORDINATE_BYTES]> {
    decode_fixed(value, COORDINATE_BYTES)?.try_into().ok()
}

pub(in crate::enrollment) fn verifying_key(x: &str, y: &str) -> Option<VerifyingKey> {
    let (x, y) = (coordinate(x)?, coordinate(y)?);
    let point = p256::Sec1Point::from_affine_coordinates(&x.into(), &y.into(), false);
    VerifyingKey::from_sec1_point(&point).ok()
}

pub(in crate::enrollment) fn is_on_curve(x: &str, y: &str) -> bool {
    verifying_key(x, y).is_some()
}

pub(in crate::enrollment) fn thumbprint_input(x: &str, y: &str) -> String {
    format!(r#"{{"crv":"P-256","kty":"EC","x":"{x}","y":"{y}"}}"#)
}

pub(in crate::enrollment) fn thumbprint(x: &str, y: &str) -> Option<String> {
    is_on_curve(x, y).then(|| encode(&Sha256::digest(thumbprint_input(x, y).as_bytes())))
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify(x: &str, y: &str, signature: &str, message: &[u8]) -> bool {
    let (Some(key), Some(bytes)) = (
        verifying_key(x, y),
        decode_fixed(signature, SIGNATURE_BYTES),
    ) else {
        return false;
    };
    Signature::from_slice(&bytes)
        .map(|signature| key.verify(message, &signature).is_ok())
        .unwrap_or(false)
}

#[cfg(test)]
pub(in crate::enrollment) struct MakSigner(SigningKey);

#[cfg(test)]
impl MakSigner {
    pub(in crate::enrollment) fn from_test_scalar(scalar: [u8; 32]) -> Self {
        match SigningKey::from_bytes(&scalar.into()) {
            Ok(key) => Self(key),
            Err(error) => panic!("test MAK scalar is invalid: {error}"),
        }
    }

    pub(in crate::enrollment) fn public_key(&self) -> Option<MakPublicKey> {
        let (x, y) = self.coordinates();
        MakPublicKey::from_coordinates(x, y)
    }

    fn coordinates(&self) -> (String, String) {
        let point = self.0.verifying_key().to_sec1_point(false);
        let coordinate =
            |value: Option<&p256::FieldBytes>| value.map(|bytes| encode(bytes)).unwrap_or_default();
        (coordinate(point.x()), coordinate(point.y()))
    }

    pub(in crate::enrollment) fn sign(&self, message: &[u8]) -> String {
        let signature: Signature = self.0.sign(message);
        encode(&signature.to_bytes())
    }

    pub(in crate::enrollment) fn sign_signature(
        &self,
        message: &[u8],
    ) -> super::schema::user_key::EcdsaSignature {
        let signature: Signature = self.0.sign(message);
        let mut bytes = [0u8; SIGNATURE_BYTES];
        bytes.copy_from_slice(&signature.to_bytes());
        super::schema::user_key::EcdsaSignature::from_bytes(&bytes)
    }
}
