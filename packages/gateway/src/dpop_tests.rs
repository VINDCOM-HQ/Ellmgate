use super::*;
use jsonwebtoken::{EncodingKey, Header, encode};
use p256::ecdsa::SigningKey;
use serde_json::json;

struct TestKey {
    signing_pem: String,
    x: String,
    y: String,
}

fn gen_key() -> TestKey {
    let sk = <SigningKey as p256::elliptic_curve::Generate>::generate();
    use p256::pkcs8::EncodePrivateKey;
    let pem = sk
        .to_pkcs8_pem(p256::pkcs8::LineEnding::LF)
        .expect("pkcs8 pem")
        .to_string();
    let vk = sk.verifying_key();
    let point = vk.to_sec1_point(false);
    let x = URL_SAFE_NO_PAD.encode(point.x().expect("x coord"));
    let y = URL_SAFE_NO_PAD.encode(point.y().expect("y coord"));
    TestKey {
        signing_pem: pem,
        x,
        y,
    }
}

fn ath_for(bearer: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bearer.as_bytes()))
}

fn make_proof(
    key: &TestKey,
    method: &str,
    htu: &str,
    bearer: &str,
    jti: &str,
    iat: i64,
    include_private_d: bool,
) -> String {
    let jwk = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": key.x,
        "y": key.y,
    });

    let mut header = Header::new(Algorithm::ES256);
    header.typ = Some("dpop+jwt".to_string());
    header.jwk = Some(serde_json::from_value(jwk).expect("jwk"));

    let claims = json!({
        "jti": jti,
        "htm": method,
        "htu": htu,
        "iat": iat,
        "ath": ath_for(bearer),
    });

    let enc = EncodingKey::from_ec_pem(key.signing_pem.as_bytes()).expect("enc key");
    let token = encode(&header, &claims, &enc).expect("encode proof");
    if !include_private_d {
        return token;
    }
    let mut parts = token.splitn(3, '.');
    let header_b64 = parts.next().expect("header segment");
    let claims_b64 = parts.next().expect("claims segment");
    let sig_b64 = parts.next().expect("sig segment");
    let mut hjson: serde_json::Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header_b64).expect("decode header"))
            .expect("header json");
    hjson["jwk"]["d"] = json!("ZmFrZS1wcml2YXRlLWtleS1tYXRlcmlhbA");
    let new_header_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&hjson).expect("ser header"));
    format!("{new_header_b64}.{claims_b64}.{sig_b64}")
}

async fn redis_conn() -> Option<ConnectionManager> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

const HTU: &str = "https://gw.example.com/v1/chat/completions";
const BEARER: &str = "eyJ.fake.bearer-token-value";

#[test]
fn thumbprint_is_stable_and_url_safe() {
    let k = gen_key();
    let t1 = jwk_thumbprint_p256(&k.x, &k.y);
    let t2 = jwk_thumbprint_p256(&k.x, &k.y);
    assert_eq!(t1, t2, "thumbprint must be deterministic");
    assert_eq!(t1.len(), 43);
    assert!(!t1.contains('=') && !t1.contains('+') && !t1.contains('/'));
}

#[test]
fn thumbprint_matches_rfc7638_known_member_order() {
    let canonical = format!(
        r#"{{"crv":"P-256","kty":"EC","x":{},"y":{}}}"#,
        json_string("AAAA"),
        json_string("BBBB")
    );
    assert_eq!(
        canonical,
        r#"{"crv":"P-256","kty":"EC","x":"AAAA","y":"BBBB"}"#
    );
}

fn direct_headers(host: &str) -> axum::http::HeaderMap {
    let mut h = axum::http::HeaderMap::new();
    h.insert(
        "host",
        host.parse()
            .unwrap_or(axum::http::HeaderValue::from_static("")),
    );
    h
}

#[test]
fn a_direct_request_reconstructs_the_listener_scheme_http() {
    let uri: axum::http::Uri = "/v1/chat/completions?model=x".parse().unwrap();
    let h = direct_headers("localhost:8787");
    assert_eq!(
        reconstruct_htu(&uri, &h, false),
        "http://localhost:8787/v1/chat/completions"
    );
    assert_eq!(
        reconstruct_htu(&uri, &h, true),
        "http://localhost:8787/v1/chat/completions"
    );
}

#[test]
fn a_trusted_proxy_forwarded_proto_and_host_shape_the_htu() {
    let uri: axum::http::Uri = "/v1/chat/completions?model=x".parse().unwrap();
    let mut h = direct_headers("internal:8787");
    h.insert("x-forwarded-host", "gw.example.com".parse().unwrap());
    h.insert("x-forwarded-proto", "https".parse().unwrap());
    assert_eq!(
        reconstruct_htu(&uri, &h, true),
        "https://gw.example.com/v1/chat/completions"
    );
    h.insert("x-forwarded-proto", "HTTPS".parse().unwrap());
    assert_eq!(
        reconstruct_htu(&uri, &h, true),
        "https://gw.example.com/v1/chat/completions"
    );
}

#[test]
fn an_untrusted_peer_forwarded_headers_are_ignored() {
    let uri: axum::http::Uri = "/v1/x".parse().unwrap();
    let mut h = direct_headers("real-host:8787");
    h.insert("x-forwarded-host", "attacker.example".parse().unwrap());
    h.insert("x-forwarded-proto", "https".parse().unwrap());
    assert_eq!(
        reconstruct_htu(&uri, &h, false),
        "http://real-host:8787/v1/x"
    );
}

#[test]
fn a_forwarded_proto_other_than_http_or_https_falls_back_to_the_listener_scheme() {
    let uri: axum::http::Uri = "/v1/x".parse().unwrap();
    for proto in ["ftp", "wss", "https:", "h t t p s"] {
        let mut h = direct_headers("gw.example.com");
        h.insert("x-forwarded-proto", proto.parse().unwrap());
        assert_eq!(
            reconstruct_htu(&uri, &h, true),
            "http://gw.example.com/v1/x",
            "{proto}"
        );
    }
}

#[test]
fn a_scheme_the_client_names_in_the_request_target_is_not_trusted() {
    let uri: axum::http::Uri = "https://localhost:8787/v1/x".parse().unwrap();
    let h = direct_headers("localhost:8787");
    assert_eq!(
        reconstruct_htu(&uri, &h, false),
        "http://localhost:8787/v1/x"
    );
    assert_eq!(
        reconstruct_htu(&uri, &axum::http::HeaderMap::new(), false),
        "http://localhost:8787/v1/x"
    );
}

#[test]
fn a_proof_signed_for_the_plain_http_listener_is_accepted_on_a_direct_request() {
    let uri: axum::http::Uri = "/v1/chat/completions".parse().unwrap();
    let h = direct_headers("localhost:8787");
    let htu = reconstruct_htu(&uri, &h, false);
    let direct = ed25519_proof(
        [9; 32],
        "POST",
        "http://localhost:8787/v1/chat/completions",
        BEARER,
        "jti-direct",
    );
    assert!(verify_proof_sync("POST", &htu, BEARER, &direct).is_ok());
    let wrong_scheme = ed25519_proof(
        [9; 32],
        "POST",
        "https://localhost:8787/v1/chat/completions",
        BEARER,
        "jti-direct-https",
    );
    assert!(verify_proof_sync("POST", &htu, BEARER, &wrong_scheme).is_err());
}

#[test]
fn canonical_htu_strips_default_ports_both_ends() {
    assert_eq!(
        canonical_htu("https://gw.example.com:443/api/v1/chat"),
        "https://gw.example.com/api/v1/chat"
    );
    assert_eq!(
        canonical_htu("http://gw.example.com:80/api/v1/chat"),
        "http://gw.example.com/api/v1/chat"
    );
    assert_eq!(
        canonical_htu("https://gw.example.com/api/v1/chat"),
        "https://gw.example.com/api/v1/chat"
    );
}

#[test]
fn canonical_htu_default_port_matches_portless() {
    let with_port = canonical_htu("https://gw.example.com:443/v1/chat/completions");
    let without = canonical_htu("https://gw.example.com/v1/chat/completions");
    assert_eq!(with_port, without);
}

#[test]
fn canonical_htu_keeps_non_default_port() {
    assert_eq!(
        canonical_htu("https://gw.example.com:8443/api/v1/chat"),
        "https://gw.example.com:8443/api/v1/chat"
    );
    assert_ne!(
        canonical_htu("https://gw.example.com:8443/api/v1/chat"),
        canonical_htu("https://gw.example.com/api/v1/chat")
    );
    assert_ne!(
        canonical_htu("https://gw.example.com:8443/api/v1/chat"),
        canonical_htu("https://gw.example.com:9443/api/v1/chat")
    );
}

#[test]
fn canonical_htu_leaves_ipv6_authority_intact() {
    assert_eq!(
        canonical_htu("https://[2001:db8::1]:443/api/v1/chat"),
        "https://[2001:db8::1]/api/v1/chat"
    );
    assert_eq!(
        canonical_htu("https://[2001:db8::1]:8443/api/v1/chat"),
        "https://[2001:db8::1]:8443/api/v1/chat"
    );
    assert_eq!(
        canonical_htu("https://[2001:db8::1]/api/v1/chat"),
        "https://[2001:db8::1]/api/v1/chat"
    );
}

#[test]
fn canonical_htu_handles_authority_without_path() {
    assert_eq!(
        canonical_htu("https://gw.example.com:443"),
        "https://gw.example.com"
    );
    assert_eq!(
        canonical_htu("https://gw.example.com:8443"),
        "https://gw.example.com:8443"
    );
}

#[test]
fn private_param_detection_catches_d() {
    let k = gen_key();
    let proof = make_proof(&k, "POST", HTU, BEARER, "jti-d", now(), true);
    assert!(proof_header_has_private_params(&proof).unwrap());

    let clean = make_proof(&k, "POST", HTU, BEARER, "jti-clean", now(), false);
    assert!(!proof_header_has_private_params(&clean).unwrap());
}

#[test]
fn constant_time_eq_behaves() {
    assert!(constant_time_eq(b"abc", b"abc"));
    assert!(!constant_time_eq(b"abc", b"abd"));
    assert!(!constant_time_eq(b"abc", b"abcd"));
}

macro_rules! require_redis {
    () => {
        match redis_conn().await {
            Some(c) => c,
            None => {
                eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
                return;
            }
        }
    };
}

#[tokio::test]
async fn good_proof_accepts_and_returns_jkt() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("good-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now(), false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    let ok = res.expect("good proof should validate");
    assert_eq!(ok.jkt, jwk_thumbprint_p256(&k.x, &k.y));
}

#[tokio::test]
async fn bad_signature_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("badsig-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now(), false);
    let mut parts: Vec<&str> = proof.split('.').collect();
    let mut sig = parts[2].to_string();
    sig.replace_range(0..1, if sig.starts_with('A') { "B" } else { "A" });
    let tampered = format!("{}.{}.{}", parts[0], parts[1], sig);
    let _ = &mut parts;
    let res = validate_proof("POST", HTU, BEARER, &tampered, &redis).await;
    assert!(res.is_err(), "tampered signature must reject");
}

#[tokio::test]
async fn wrong_key_rejects() {
    let redis = require_redis!();
    let signer = gen_key();
    let advertised = gen_key();
    let jti = format!("wrongkey-{}", uuid::Uuid::new_v4());
    let claims = json!({
        "jti": jti, "htm": "POST", "htu": HTU, "iat": now(), "ath": ath_for(BEARER),
    });
    let mut header = Header::new(Algorithm::ES256);
    header.typ = Some("dpop+jwt".to_string());
    header.jwk = Some(
        serde_json::from_value(json!({
            "kty":"EC","crv":"P-256","x":advertised.x,"y":advertised.y
        }))
        .unwrap(),
    );
    let enc = EncodingKey::from_ec_pem(signer.signing_pem.as_bytes()).unwrap();
    let proof = encode(&header, &claims, &enc).unwrap();
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "jwk not matching signer must reject");
}

#[tokio::test]
async fn wrong_htm_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("htm-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "GET", HTU, BEARER, &jti, now(), false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "htm mismatch must reject");
}

#[tokio::test]
async fn wrong_htu_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("htu-{}", uuid::Uuid::new_v4());
    let proof = make_proof(
        &k,
        "POST",
        "https://evil.example/v1/x",
        BEARER,
        &jti,
        now(),
        false,
    );
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "htu mismatch must reject");
}

#[tokio::test]
async fn stale_iat_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("iat-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now() - 600, false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "stale iat must reject");
}

#[tokio::test]
async fn future_iat_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("fiat-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now() + 600, false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "future iat must reject");
}

#[tokio::test]
async fn wrong_ath_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("ath-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, "some-other-token", &jti, now(), false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "ath bound to other token must reject");
}

#[tokio::test]
async fn private_jwk_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("priv-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now(), true);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "jwk with private params must reject");
}

#[tokio::test]
async fn wrong_typ_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("typ-{}", uuid::Uuid::new_v4());
    let claims = json!({
        "jti": jti, "htm": "POST", "htu": HTU, "iat": now(), "ath": ath_for(BEARER),
    });
    let mut header = Header::new(Algorithm::ES256);
    header.typ = Some("jwt".to_string());
    header.jwk = Some(
        serde_json::from_value(json!({
            "kty":"EC","crv":"P-256","x":k.x,"y":k.y
        }))
        .unwrap(),
    );
    let enc = EncodingKey::from_ec_pem(k.signing_pem.as_bytes()).unwrap();
    let proof = encode(&header, &claims, &enc).unwrap();
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "typ != dpop+jwt must reject");
}

#[tokio::test]
async fn replayed_jti_rejects() {
    let redis = require_redis!();
    let k = gen_key();
    let jti = format!("replay-{}", uuid::Uuid::new_v4());
    let proof = make_proof(&k, "POST", HTU, BEARER, &jti, now(), false);
    assert!(
        validate_proof("POST", HTU, BEARER, &proof, &redis)
            .await
            .is_ok()
    );
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(res.is_err(), "replayed jti must reject");
}

#[tokio::test]
async fn a_replay_cache_that_times_out_is_unavailable_rather_than_an_authentication_failure()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::redis_support::tests::{Answer, manager};
    let redis = manager(vec![Answer::Silent]).await?;
    let proof = make_proof(&gen_key(), "POST", HTU, BEARER, "jti-timeout", now(), false);
    let res = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(matches!(res.err(), Some(GatewayError::ServiceUnavailable)));
    Ok(())
}

#[tokio::test]
async fn a_jti_already_recorded_is_a_replay() -> Result<(), Box<dyn std::error::Error>> {
    use crate::redis_support::tests::{Answer, manager};
    let redis = manager(vec![Answer::Stored, Answer::Exists]).await?;
    let key = gen_key();
    let proof = make_proof(&key, "POST", HTU, BEARER, "jti-once", now(), false);
    assert!(
        validate_proof("POST", HTU, BEARER, &proof, &redis)
            .await
            .is_ok()
    );
    let replay = validate_proof("POST", HTU, BEARER, &proof, &redis).await;
    assert!(matches!(replay.err(), Some(GatewayError::Unauthenticated)));
    Ok(())
}

pub(crate) fn ed25519_proof(
    seed: [u8; 32],
    method: &str,
    htu: &str,
    access_token: &str,
    jti: &str,
) -> String {
    use ed25519_dalek::Signer as _;
    let key = ed25519_dalek::SigningKey::from_bytes(&seed);
    let header = json!({
        "typ": "dpop+jwt",
        "alg": "EdDSA",
        "jwk": {
            "kty": "OKP",
            "crv": "Ed25519",
            "x": URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes()),
        },
    });
    let claims = json!({
        "jti": jti,
        "htm": method,
        "htu": htu,
        "iat": chrono::Utc::now().timestamp(),
        "ath": URL_SAFE_NO_PAD.encode(Sha256::digest(access_token.as_bytes())),
    });
    let input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(header.to_string()),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    let signature = key.sign(input.as_bytes());
    format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature.to_bytes()))
}

pub(crate) fn ed25519_thumbprint(seed: [u8; 32]) -> String {
    let key = ed25519_dalek::SigningKey::from_bytes(&seed);
    URL_SAFE_NO_PAD.encode(crate::device_assertion::cert::thumbprint(
        &key.verifying_key(),
    ))
}

#[tokio::test]
async fn an_ed25519_proof_validates_and_yields_the_rfc7638_okp_thumbprint()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::redis_support::tests::{Answer, manager};
    let redis = manager(vec![Answer::Stored]).await?;
    let proof = ed25519_proof([7; 32], "POST", HTU, BEARER, "jti-ed25519");
    let verified = validate_proof("POST", HTU, BEARER, &proof, &redis).await?;
    assert_eq!(verified.jkt, ed25519_thumbprint([7; 32]));
    Ok(())
}

#[test]
fn an_ed25519_proof_with_a_tampered_signature_or_claims_is_refused() {
    let proof = ed25519_proof([7; 32], "POST", HTU, BEARER, "jti-tamper");
    let mut parts: Vec<String> = proof.split('.').map(str::to_string).collect();
    parts[1] = URL_SAFE_NO_PAD.encode(
        json!({ "jti": "x", "htm": "POST", "htu": HTU, "iat": now(), "ath": ath_for(BEARER) })
            .to_string(),
    );
    assert!(verify_proof_sync("POST", HTU, BEARER, &parts.join(".")).is_err());
    assert!(verify_proof_sync("POST", HTU, "another-token", &proof).is_err());
    assert!(verify_proof_sync("GET", HTU, BEARER, &proof).is_err());
}

#[test]
fn a_proof_whose_alg_does_not_match_its_key_type_is_refused() {
    let proof = ed25519_proof([7; 32], "POST", HTU, BEARER, "jti-mismatch");
    let mut parts: Vec<String> = proof.split('.').map(str::to_string).collect();
    let k = gen_key();
    parts[0] = URL_SAFE_NO_PAD.encode(
        json!({
            "typ": "dpop+jwt",
            "alg": "EdDSA",
            "jwk": { "kty": "EC", "crv": "P-256", "x": k.x, "y": k.y },
        })
        .to_string(),
    );
    assert!(verify_proof_sync("POST", HTU, BEARER, &parts.join(".")).is_err());
    let mut hs = parts.clone();
    hs[0] = URL_SAFE_NO_PAD.encode(
        json!({ "typ": "dpop+jwt", "alg": "HS256", "jwk": { "kty": "oct", "k": "AAAA" } })
            .to_string(),
    );
    assert!(verify_proof_sync("POST", HTU, BEARER, &hs.join(".")).is_err());
}
