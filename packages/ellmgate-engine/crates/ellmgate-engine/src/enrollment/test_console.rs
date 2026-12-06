use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use ed25519_dalek::{Signer, Verifier};
use serde_json::{Value, json};

use super::protocol::{
    ClientProofInput, ProofPurpose, ServerProofInput, UnsignedDeviceProof, client_proof_message,
    derive_enrollment_key, device_proof_message, parse_token, server_proof_message, thumbprint,
};
use super::schema::protocol::{EnrollRequest, decode_fixed, encode};
use crate::config_signature::{derive_kid, sha256_hex};

pub const TOKEN: &str =
    "egt_3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
pub const DEPLOYMENT: &str = "11111111-1111-4111-8111-111111111111";
pub const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
pub const SIGNING_SEED: [u8; 32] = [
    0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f,
    0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f,
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mode {
    Accept,
    Refuse,
    RateLimited,
    Unavailable,
    Redirect,
    WrongConsole,
    ForgedProof,
    Revoked,
    RejectsMak,
}

#[derive(Default)]
pub struct Seen {
    pub enroll_bodies: Vec<Value>,
    pub unenroll_proofs: Vec<(String, bool)>,
    pub bootstrap_headers: Vec<HeaderMap>,
    pub device_key: Option<String>,
    pub mak_thumbprint: Option<String>,
    pub attest_bodies: Vec<Value>,
    pub attest_fault: Option<StatusCode>,
    pub attest_answer_lost: bool,
    pub user_key: user_key::UserKeySeen,
}

pub struct Console {
    pub url: String,
    pub mode: Arc<Mutex<Mode>>,
    pub seen: Arc<Mutex<Seen>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Console {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Clone)]
pub struct Shared {
    pub url: Arc<Mutex<String>>,
    pub mode: Arc<Mutex<Mode>>,
    pub seen: Arc<Mutex<Seen>>,
}

impl Shared {
    pub fn mode(&self) -> Mode {
        self.mode
            .lock()
            .map(|mode| *mode)
            .unwrap_or(Mode::Unavailable)
    }

    pub fn url(&self) -> String {
        self.url.lock().map(|url| url.clone()).unwrap_or_default()
    }
}

pub fn signing_public_key() -> (String, String) {
    let public_key = encode(
        ed25519_dalek::SigningKey::from_bytes(&SIGNING_SEED)
            .verifying_key()
            .as_bytes(),
    );
    let kid = derive_kid(&public_key).unwrap_or_default();
    (kid, public_key)
}

pub fn sign_envelope(envelope: &Value) -> String {
    let encoded = encode(envelope.to_string().as_bytes());
    let signature = ed25519_dalek::SigningKey::from_bytes(&SIGNING_SEED).sign(encoded.as_bytes());
    format!("{encoded}.{}", encode(&signature.to_bytes()))
}

pub struct Envelope<'a> {
    pub typ: &'a str,
    pub version: &'a str,
    pub user_id: &'a str,
    pub nonce: Option<&'a str>,
    pub audience: &'a str,
    pub ttl: u64,
}

pub fn envelope_for(envelope: &Envelope<'_>, body: &str) -> Value {
    let (kid, _) = signing_public_key();
    let now = crate::clock::now_ms() / 1000;
    let mut value = json!({
        "v": 2,
        "alg": "Ed25519",
        "typ": envelope.typ,
        "kid": kid,
        "tenantId": DEPLOYMENT,
        "userId": envelope.user_id,
        "version": envelope.version,
        "iat": now,
        "exp": now + envelope.ttl,
        "aud": envelope.audience,
        "bodySha256": sha256_hex(body),
    });
    if let (Some(nonce), Value::Object(map)) = (envelope.nonce, &mut value) {
        map.insert(String::from("nonce"), Value::from(nonce));
    }
    value
}

fn bound_envelope(typ: &str, body: &str, nonce: &str, audience: &str) -> Value {
    let version = format!("{typ}-v1");
    envelope_for(
        &Envelope {
            typ,
            version: &version,
            user_id: ENROLLMENT,
            nonce: Some(nonce),
            audience,
            ttl: 300,
        },
        body,
    )
}

pub fn signed_with(status: StatusCode, envelope: &Envelope<'_>, body: String) -> Response {
    let header = sign_envelope(&envelope_for(envelope, &body));
    (
        status,
        [
            ("x-ellmgate-config-signature", header),
            ("cache-control", String::from("no-store")),
            ("content-type", String::from("application/json")),
        ],
        body,
    )
        .into_response()
}

pub fn signed_refusal(envelope: &Envelope<'_>, notice: &str) -> Response {
    let header = sign_envelope(&envelope_for(envelope, notice));
    (
        StatusCode::FORBIDDEN,
        [
            ("x-ellmgate-config-signature", header),
            ("cache-control", String::from("no-store")),
            ("content-type", String::from("application/json")),
            (
                ellmgate_engine_api::errors::ERROR_CODE_HEADER,
                String::from(crate::enrollment::verify::SIGNED_REFUSAL_CODE),
            ),
        ],
        crate::enrollment::verify::signed_refusal_body(notice),
    )
        .into_response()
}

fn signed(status: StatusCode, typ: &str, body: String, nonce: &str, audience: &str) -> Response {
    let header = sign_envelope(&bound_envelope(typ, &body, nonce, audience));
    (
        status,
        [
            ("x-ellmgate-config-signature", header),
            ("cache-control", String::from("no-store")),
            ("content-type", String::from("application/json")),
        ],
        body,
    )
        .into_response()
}

async fn enroll(State(shared): State<Shared>, raw: Bytes) -> Response {
    let mode = shared.mode();
    let console_url = shared.url();
    if serde_json::from_slice::<Value>(&raw)
        .ok()
        .and_then(|value| value["v"].as_u64())
        == Some(2)
    {
        return user_key::enroll_v2(&shared, mode, &console_url, &raw);
    }
    let Ok(request) = serde_json::from_slice::<EnrollRequest>(&raw) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"code": "invalid_request", "message": "Invalid request", "status": 400}})),
        )
            .into_response();
    };
    if let Ok(mut seen) = shared.seen.lock() {
        seen.enroll_bodies
            .push(serde_json::from_slice(&raw).unwrap_or(Value::Null));
        seen.device_key = Some(request.device_key_pub.as_ref().to_string());
    }
    match mode {
        Mode::Refuse => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error": {"code": "enrollment_failed", "message": "Enrolment failed", "status": 401}})),
            )
                .into_response();
        }
        Mode::RateLimited => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [("retry-after", "42")],
                Json(json!({"error": {"code": "rate_limited", "message": "Slow down", "status": 429, "retryAfterSeconds": 42}})),
            )
                .into_response();
        }
        Mode::Unavailable => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error": {"code": "enrollment_unavailable", "message": "Unavailable", "status": 503}})),
            )
                .into_response();
        }
        Mode::Redirect => {
            return (
                StatusCode::FOUND,
                [("location", "https://phish.example.com")],
            )
                .into_response();
        }
        _ => {}
    }
    let Some(token) = parse_token(TOKEN) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(key) = derive_enrollment_key(&token) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let client = ClientProofInput {
        console_url: &console_url,
        nonce: request.nonce.as_ref(),
        device_key_pub: request.device_key_pub.as_ref(),
    };
    let expected = super::protocol::compute_client_proof(&key, &client);
    if client_proof_message(&client).is_none()
        || expected.as_deref() != Some(request.client_proof.as_ref())
        || request.console_url.as_ref() != console_url
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": {"code": "enrollment_failed", "message": "Enrolment failed", "status": 401}})),
        )
            .into_response();
    }
    let (kid, public_key) = signing_public_key();
    let body_console = if mode == Mode::WrongConsole {
        String::from("https://other.example.com")
    } else {
        console_url.clone()
    };
    let server = ServerProofInput {
        enrollment_id: ENROLLMENT,
        deployment_id: DEPLOYMENT,
        kid: &kid,
        nonce: request.nonce.as_ref(),
        console_url: &console_url,
    };
    let proof = if mode == Mode::ForgedProof {
        "A".repeat(43)
    } else {
        server_proof_message(&server)
            .and_then(|_| hmac_proof(&key, &server))
            .unwrap_or_default()
    };
    let issued_at = chrono::DateTime::from_timestamp(
        i64::try_from(crate::clock::now_ms() / 1000).unwrap_or(0),
        0,
    )
    .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
    .unwrap_or_default();
    let body = json!({
        "v": 1,
        "enrollmentId": ENROLLMENT,
        "deploymentId": DEPLOYMENT,
        "consoleUrl": body_console,
        "signingKey": {"kid": kid, "publicKey": public_key},
        "chain": [],
        "issuedAt": issued_at,
        "serverProof": proof,
    })
    .to_string();
    let audience = thumbprint(request.device_key_pub.as_ref()).unwrap_or_default();
    signed(
        StatusCode::OK,
        "enrollment",
        body,
        request.nonce.as_ref(),
        &audience,
    )
}

fn hmac_proof(
    key: &super::protocol::EnrollmentKey,
    input: &ServerProofInput<'_>,
) -> Option<String> {
    super::protocol::compute_server_proof_for_tests(key, input)
}

fn verify_proof(
    headers: &HeaderMap,
    purpose: ProofPurpose,
    device_key: Option<&str>,
) -> Option<(String, String)> {
    let get = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let enrollment_id = get(super::protocol::ENROLLMENT_ID_HEADER)?;
    let ts = get(super::protocol::TIMESTAMP_HEADER)?
        .parse::<u64>()
        .ok()?;
    let nonce = get(super::protocol::NONCE_HEADER)?;
    let signature = decode_fixed(get(super::protocol::SIGNATURE_HEADER)?, 64)?;
    let key = decode_fixed(device_key?, 32)?;
    let key = ed25519_dalek::VerifyingKey::from_bytes(&<[u8; 32]>::try_from(key).ok()?).ok()?;
    let message = device_proof_message(
        purpose,
        &UnsignedDeviceProof {
            enrollment_id,
            ts,
            nonce,
        },
    )?;
    let signature = ed25519_dalek::Signature::from_bytes(&<[u8; 64]>::try_from(signature).ok()?);
    key.verify(message.as_bytes(), &signature).ok()?;
    Some((enrollment_id.to_string(), nonce.to_string()))
}

async fn unenroll(State(shared): State<Shared>, headers: HeaderMap) -> Response {
    let device_key = shared
        .seen
        .lock()
        .ok()
        .and_then(|seen| seen.device_key.clone());
    let verified = verify_proof(&headers, ProofPurpose::Unenroll, device_key.as_deref());
    if let Ok(mut seen) = shared.seen.lock() {
        seen.unenroll_proofs.push((
            verified
                .as_ref()
                .map(|(id, _)| id.clone())
                .unwrap_or_default(),
            verified.is_some(),
        ));
    }
    let Some((enrollment_id, _)) = verified else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": {"code": "device_proof_failed", "message": "Proof refused", "status": 401}})),
        )
            .into_response();
    };
    Json(json!({"data": {"state": "unenrolled", "enrollmentId": enrollment_id}})).into_response()
}

async fn bootstrap(State(shared): State<Shared>, headers: HeaderMap) -> Response {
    let mode = shared
        .mode
        .lock()
        .map(|mode| *mode)
        .unwrap_or(Mode::Unavailable);
    let device_key = shared
        .seen
        .lock()
        .ok()
        .and_then(|seen| seen.device_key.clone());
    if let Ok(mut seen) = shared.seen.lock() {
        seen.bootstrap_headers.push(headers.clone());
    }
    let verified = verify_proof(&headers, ProofPurpose::Bootstrap, device_key.as_deref());
    match (mode, verified, device_key) {
        (Mode::Revoked, Some((enrollment_id, nonce)), Some(device_key)) => {
            let body = json!({
                "v": 1,
                "code": "enrollment_revoked",
                "enrollment": {"state": "revoked", "enrollmentId": enrollment_id},
                "revokedAt": "2027-01-15T07:00:00.000Z",
            })
            .to_string();
            let audience = thumbprint(&device_key).unwrap_or_default();
            let header = sign_envelope(&bound_envelope("revocation", &body, &nonce, &audience));
            (
                StatusCode::FORBIDDEN,
                [
                    ("x-ellmgate-config-signature", header),
                    ("cache-control", String::from("no-store")),
                    ("content-type", String::from("application/json")),
                ],
                crate::enrollment::verify::signed_refusal_body(&body),
            )
                .into_response()
        }
        _ => (StatusCode::SERVICE_UNAVAILABLE, "unavailable").into_response(),
    }
}

#[path = "test_console_user_key.rs"]
pub mod user_key;

pub async fn start(mode: Mode) -> Console {
    let shared = Shared {
        url: Arc::new(Mutex::new(String::new())),
        mode: Arc::new(Mutex::new(mode)),
        seen: Arc::new(Mutex::new(Seen::default())),
    };
    let app = Router::new()
        .route(super::client::ENROLL_PATH, post(enroll))
        .route(super::client::UNENROLL_PATH, post(unenroll))
        .route("/api/v1/device/bootstrap", axum::routing::post(bootstrap))
        .route(
            super::client::MACHINE_ATTESTATION_PATH,
            post(user_key::machine_attestation),
        )
        .merge(user_key::routes())
        .with_state(shared.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind test console");
    let port = listener.local_addr().expect("address").port();
    let url = format!("http://127.0.0.1:{port}");
    if let Ok(mut slot) = shared.url.lock() {
        *slot = url.clone();
    }
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Console {
        url,
        mode: shared.mode,
        seen: shared.seen,
        task,
    }
}
