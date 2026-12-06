use axum::http::{HeaderMap, Uri};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

use ed25519_dalek::{Signature, VerifyingKey};

use crate::trusted_issuers::signature::b64url_decode;

pub const DEVICE_ASSERTION_DOMAIN: &str = "ellmgate-device-assertion-v1";
const MAX_METHOD_LEN: usize = 16;
const ATH_LEN: usize = 43;

#[must_use]
pub fn canonical_htu(htu: &str) -> String {
    let target = htu.find(['?', '#']).map_or(htu, |end| &htu[..end]);
    crate::dpop::canonical_htu(target)
}

#[must_use]
pub fn ath(bearer: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bearer.as_bytes()))
}

fn method_well_formed(htm: &str) -> bool {
    (1..=MAX_METHOD_LEN).contains(&htm.len()) && htm.bytes().all(|byte| byte.is_ascii_uppercase())
}

fn ath_well_formed(ath: &str) -> bool {
    ath.len() == ATH_LEN && b64url_decode(ath).is_some_and(|bytes| bytes.len() == 32)
}

#[must_use]
pub fn assertion_message(
    htm: &str,
    canonical_htu: &str,
    ath: &str,
    ts: u64,
    nonce: &str,
) -> Option<String> {
    let ts = ts.to_string();
    let fields = [DEVICE_ASSERTION_DOMAIN, htm, canonical_htu, ath, &ts, nonce];
    let acceptable = method_well_formed(htm)
        && ath_well_formed(ath)
        && fields.iter().all(|field| !field.contains('\n'));
    acceptable.then(|| fields.join("\n"))
}

#[must_use]
pub fn verify_assertion(user_key: &VerifyingKey, signature: &Signature, message: &str) -> bool {
    user_key
        .verify_strict(message.as_bytes(), signature)
        .is_ok()
}

fn header_host(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

#[must_use]
pub fn htu_alternates(
    uri: &Uri,
    headers: &HeaderMap,
    primary: &str,
    peer_trusted: bool,
) -> Vec<String> {
    let hosts = [
        peer_trusted
            .then(|| header_host(headers, "x-forwarded-host"))
            .flatten(),
        header_host(headers, "host"),
        uri.authority()
            .map(|authority| authority.as_str().to_string()),
    ];
    let primary = canonical_htu(primary);
    let mut alternates: Vec<String> = Vec::new();
    for host in hosts.into_iter().flatten() {
        for scheme in ["https", "http"] {
            let candidate = canonical_htu(&format!("{scheme}://{host}{}", uri.path()));
            if candidate != primary && !alternates.contains(&candidate) {
                alternates.push(candidate);
            }
        }
    }
    alternates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alternates_cover_both_schemes_for_every_presented_host_except_the_primary() {
        let uri: Uri = "/api/v1/chat?stream=true".parse().unwrap_or_default();
        let mut headers = HeaderMap::new();
        if let Ok(value) = "gateway.internal:8080".parse() {
            headers.insert("host", value);
        }
        if let Ok(value) = "gw.example.com, proxy".parse() {
            headers.insert("x-forwarded-host", value);
        }
        let alternates = htu_alternates(
            &uri,
            &headers,
            "https://gw.example.com:443/api/v1/chat",
            true,
        );
        assert_eq!(
            alternates,
            vec![
                "http://gw.example.com/api/v1/chat".to_string(),
                "https://gateway.internal:8080/api/v1/chat".to_string(),
                "http://gateway.internal:8080/api/v1/chat".to_string(),
            ]
        );
    }

    #[test]
    fn a_forwarded_host_is_only_an_alternate_behind_a_trusted_proxy() {
        let uri: Uri = "/api/v1/chat".parse().unwrap_or_default();
        let mut headers = HeaderMap::new();
        if let Ok(value) = "gateway.internal".parse() {
            headers.insert("host", value);
        }
        if let Ok(value) = "attacker.example.com".parse() {
            headers.insert("x-forwarded-host", value);
        }
        let alternates = htu_alternates(
            &uri,
            &headers,
            "https://gateway.internal/api/v1/chat",
            false,
        );
        assert!(
            alternates.iter().all(|htu| !htu.contains("attacker")),
            "{alternates:?}"
        );
        let trusted = htu_alternates(&uri, &headers, "https://gateway.internal/api/v1/chat", true);
        assert!(trusted.iter().any(|htu| htu.contains("attacker")));
    }

    #[test]
    fn a_field_with_a_line_feed_or_a_malformed_ath_has_no_message() {
        let ath = ath("bearer");
        assert!(assertion_message("POST", "https://h/p", &ath, 1, "n").is_some());
        assert!(assertion_message("POST", "https://h/p\nx", &ath, 1, "n").is_none());
        assert!(assertion_message("POST", "https://h/p", "short", 1, "n").is_none());
        assert!(assertion_message("Post", "https://h/p", &ath, 1, "n").is_none());
        assert!(assertion_message("", "https://h/p", &ath, 1, "n").is_none());
    }

    const DALEK_2_PUBLIC_KEY: &str = "dVxMuSVsp83ErP3Gz-7ahJAX5bn5UU6ZGRvWfgsNQnY";
    const DALEK_2_SIGNATURE: &str =
        "MoIxAUAFocbNiXRoeCWWFYAn19YuCJ4oCr-wxxqTj471rxpgtDd3QAQcErsW19SNsDHHNOBDziUUEDjlkbACAA";

    fn dalek_2_message(ts: u64) -> String {
        assertion_message(
            "POST",
            "https://gw.example.com/v1/chat/completions",
            &ath("dalek-2-compat-bearer"),
            ts,
            "dalek2-compat-nonce-0001",
        )
        .unwrap_or_default()
    }

    #[test]
    fn a_device_assertion_signed_by_ed25519_dalek_2_verifies_and_is_reproduced() {
        use ed25519_dalek::Signer as _;
        let seed: [u8; 32] =
            core::array::from_fn(|index| u8::try_from(index * 7 + 3).unwrap_or_default());
        let key = crate::device_assertion::cert::verifying_key(DALEK_2_PUBLIC_KEY)
            .unwrap_or_else(|| panic!("fixture key"));
        let bytes = b64url_decode(DALEK_2_SIGNATURE).unwrap_or_default();
        let signature = Signature::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}"));
        let message = dalek_2_message(1_767_225_600);
        assert!(verify_assertion(&key, &signature, &message));
        assert!(!verify_assertion(
            &key,
            &signature,
            &dalek_2_message(1_767_225_601)
        ));
        let signer = ed25519_dalek::SigningKey::from_bytes(&seed);
        assert_eq!(signer.verifying_key(), key);
        assert_eq!(
            URL_SAFE_NO_PAD.encode(signer.sign(message.as_bytes()).to_bytes()),
            DALEK_2_SIGNATURE
        );
    }
}
