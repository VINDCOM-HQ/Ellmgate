use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::Router;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use p256::ecdsa::SigningKey;
use p256::pkcs8::EncodePrivateKey;
use serde_json::{Value, json};
use tokio::sync::RwLock;

pub(crate) use super::test_signer::TrustSigner;

pub(crate) struct TestKey {
    pub(crate) kid: String,
    pub(crate) pem: String,
    pub(crate) jwk: Value,
}

pub(crate) fn test_key(kid: &str) -> TestKey {
    let sk = <SigningKey as p256::elliptic_curve::Generate>::generate();
    let pem = sk
        .to_pkcs8_pem(p256::pkcs8::LineEnding::LF)
        .expect("pkcs8")
        .to_string();
    let point = sk.verifying_key().to_sec1_point(false);
    let jwk = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(point.x().expect("x")),
        "y": URL_SAFE_NO_PAD.encode(point.y().expect("y")),
        "kid": kid,
        "alg": "ES256",
        "use": "sig",
    });
    TestKey {
        kid: kid.to_string(),
        pem,
        jwk,
    }
}

pub(crate) fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub(crate) fn claims(iss: &str, aud: &str, azp: &str, tid: &str) -> Value {
    json!({
        "iss": iss,
        "aud": aud,
        "sub": "subject-1",
        "tid": tid,
        "azp": azp,
        "iat": now(),
        "exp": now() + 300,
        "client_id": azp,
        "jti": "issuer-test-token",
    })
}

pub(crate) fn mint(key: &TestKey, claims: &Value) -> String {
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(key.kid.clone());
    header.typ = Some(String::from("at+jwt"));
    encode(
        &header,
        claims,
        &EncodingKey::from_ec_pem(key.pem.as_bytes()).expect("enc"),
    )
    .expect("encode")
}

#[derive(Clone, Default)]
pub(crate) struct Fixture {
    pub(crate) bodies: Arc<RwLock<std::collections::HashMap<String, (StatusCode, Value)>>>,
    pub(crate) hits: Arc<std::sync::Mutex<std::collections::HashMap<String, usize>>>,
    pub(crate) authorizations: Arc<std::sync::Mutex<Vec<String>>>,
    pub(crate) total: Arc<AtomicUsize>,
    pub(crate) streams: Arc<RwLock<std::collections::HashMap<String, Vec<u8>>>>,
    pub(crate) signed: Arc<RwLock<std::collections::HashMap<String, (String, String)>>>,
}

impl Fixture {
    pub(crate) async fn set(&self, path: &str, status: StatusCode, body: Value) {
        self.bodies
            .write()
            .await
            .insert(path.to_string(), (status, body));
    }

    pub(crate) async fn stream(&self, path: &str, body: Vec<u8>) {
        self.streams.write().await.insert(path.to_string(), body);
    }

    pub(crate) fn hits(&self, path: &str) -> usize {
        self.hits.lock().unwrap().get(path).copied().unwrap_or(0)
    }
}

pub(crate) async fn serve(fixture: Fixture) -> String {
    let app = Router::new().fallback({
        let fixture = fixture.clone();
        move |request: axum::extract::Request| {
            let fixture = fixture.clone();
            async move {
                let path = request.uri().path().to_string();
                fixture.total.fetch_add(1, Ordering::SeqCst);
                *fixture
                    .hits
                    .lock()
                    .unwrap()
                    .entry(path.clone())
                    .or_insert(0) += 1;
                if let Some(value) = request.headers().get("authorization") {
                    fixture
                        .authorizations
                        .lock()
                        .unwrap()
                        .push(value.to_str().unwrap_or_default().to_string());
                }
                if let Some((body, signature)) = fixture.signed.read().await.get(&path).cloned() {
                    return (
                        [
                            ("content-type", "application/json".to_string()),
                            ("x-ellmgate-config-signature", signature),
                        ],
                        body,
                    )
                        .into_response();
                }
                if let Some(bytes) = fixture.streams.read().await.get(&path).cloned() {
                    let chunks: Vec<Result<Vec<u8>, std::io::Error>> =
                        bytes.chunks(8192).map(|chunk| Ok(chunk.to_vec())).collect();
                    return axum::body::Body::from_stream(futures::stream::iter(chunks))
                        .into_response();
                }
                match fixture.bodies.read().await.get(&path).cloned() {
                    Some((status, body)) => (status, axum::Json(body)).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}")
}

impl Fixture {
    pub(crate) async fn set_signed(&self, path: &str, body: &str, header: &str) {
        self.signed
            .write()
            .await
            .insert(path.to_string(), (body.to_string(), header.to_string()));
    }
}
