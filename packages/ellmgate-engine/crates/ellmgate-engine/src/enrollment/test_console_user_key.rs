use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde_json::{Value, json};

use super::{
    DEPLOYMENT, ENROLLMENT, Envelope, Mode, Shared, TOKEN, signed_refusal, signed_with,
    signing_public_key, verify_proof,
};
use crate::enrollment::protocol::{ProofPurpose, derive_enrollment_key, parse_token, thumbprint};
use crate::enrollment::schema::user_key::{
    EnrollRequestV2, MachineAttestationRequest, MakPublicKey, RegisterRequest,
};
use crate::enrollment::user_key_client::REGISTER_PATH;
#[cfg(test)]
use crate::enrollment::user_key_client::RELINQUISH_PATH;
#[cfg(test)]
use crate::enrollment::user_key_headers::{
    ProofHeaders, UnsignedUserKeyProof, read_proof_headers, verify_user_key_proof,
};
use crate::enrollment::user_key_protocol::{
    ClientProofV2Input, MakAttestInput, ServerProofV2Input, ath, compute_client_proof_v2,
    server_proof_v2_message, verify_mak_attest, verify_mak_attest_authorisation, verify_mak_cosign,
    verify_mak_possession, verify_register_proof,
};
use crate::enrollment::user_key_sign::registration_notice_key_id;

pub const SUBJECT: &str = "a1b2c3d4-0000-4000-8000-00000000a001";
pub const REGISTERED_KEY_ID: &str = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum UserKeyMode {
    #[default]
    Accept,
    Blocked,
    CapReached,
    NotFound,
    Unavailable,
    MachineRevoked,
    Slow,
}

#[derive(Default)]
pub struct UserKeySeen {
    pub mode: UserKeyMode,
    pub(in crate::enrollment) mak: Option<MakPublicKey>,
    pub registrations: Vec<Value>,
    pub bearers: Vec<String>,
    pub keys: HashMap<String, String>,
    pub relinquished: Vec<(String, Value)>,
    pub arrived: usize,
}

fn refusal(status: StatusCode, code: &str) -> Response {
    (
        status,
        Json(json!({ "error": { "code": code, "message": code, "status": status.as_u16() } })),
    )
        .into_response()
}

fn issued_at() -> String {
    chrono::DateTime::from_timestamp(i64::try_from(crate::clock::now_ms() / 1000).unwrap_or(0), 0)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

pub fn enroll_v2(shared: &Shared, mode: Mode, console_url: &str, raw: &[u8]) -> Response {
    if let Ok(mut seen) = shared.seen.lock() {
        seen.enroll_bodies
            .push(serde_json::from_slice(raw).unwrap_or(Value::Null));
    }
    if mode == Mode::RejectsMak {
        return refusal(StatusCode::BAD_REQUEST, "machine_attestation_failed");
    }
    let Ok(request) = serde_json::from_slice::<EnrollRequestV2>(raw) else {
        return refusal(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if let Ok(mut seen) = shared.seen.lock() {
        seen.device_key = Some(request.device_key_pub.as_ref().to_string());
    }
    if mode == Mode::Refuse {
        return refusal(StatusCode::UNAUTHORIZED, "enrollment_failed");
    }
    let (Some(token), Some(mak)) = (parse_token(TOKEN), request.mak.as_ref()) else {
        return refusal(StatusCode::UNAUTHORIZED, "enrollment_failed");
    };
    let Some(key) = derive_enrollment_key(&token) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let mak_thumbprint = mak.public_key.thumbprint();
    let expected = compute_client_proof_v2(
        &key,
        &ClientProofV2Input {
            console_url,
            nonce: request.nonce.as_ref(),
            device_key_pub: request.device_key_pub.as_ref(),
            mak_thumbprint: Some(&mak_thumbprint),
            mak_protection: Some(mak.protection.as_str()),
        },
    );
    if expected.as_deref() != Some(request.client_proof.as_ref())
        || !verify_mak_possession(&request)
        || request.console_url.as_ref() != console_url
    {
        return refusal(StatusCode::UNAUTHORIZED, "enrollment_failed");
    }
    if let Ok(mut seen) = shared.seen.lock() {
        seen.mak_thumbprint = Some(mak_thumbprint.clone());
        seen.user_key.mak = Some(mak.public_key.clone());
    }
    let (kid, public_key) = signing_public_key();
    let server = ServerProofV2Input {
        enrollment_id: ENROLLMENT,
        deployment_id: DEPLOYMENT,
        kid: &kid,
        nonce: request.nonce.as_ref(),
        console_url,
        mak_thumbprint: Some(&mak_thumbprint),
    };
    let proof = server_proof_v2_message(&server)
        .and_then(|message| key.mac_message(&message))
        .unwrap_or_default();
    let body = json!({
        "v": 2,
        "enrollmentId": ENROLLMENT,
        "deploymentId": DEPLOYMENT,
        "consoleUrl": console_url,
        "signingKey": {"kid": kid, "publicKey": public_key},
        "chain": [],
        "issuedAt": issued_at(),
        "makThumbprint": mak_thumbprint,
        "serverProof": proof,
    })
    .to_string();
    let audience = thumbprint(request.device_key_pub.as_ref()).unwrap_or_default();
    signed_with(
        StatusCode::OK,
        &Envelope {
            typ: "enrollment",
            version: "enrollment-v2",
            user_id: ENROLLMENT,
            nonce: Some(request.nonce.as_ref()),
            audience: &audience,
            ttl: 300,
        },
        body,
    )
}

pub async fn machine_attestation(
    State(shared): State<Shared>,
    headers: HeaderMap,
    raw: Bytes,
) -> Response {
    let device_key = shared
        .seen
        .lock()
        .ok()
        .and_then(|seen| seen.device_key.clone());
    let Some((enrollment_id, nonce)) =
        verify_proof(&headers, ProofPurpose::Attest, device_key.as_deref())
    else {
        return refusal(StatusCode::UNAUTHORIZED, "device_proof_failed");
    };
    let (Some(device_key), Ok(request)) = (
        device_key,
        serde_json::from_slice::<MachineAttestationRequest>(&raw),
    ) else {
        return refusal(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let console_url = shared.url();
    let device_thumbprint = thumbprint(&device_key).unwrap_or_default();
    let mak_thumbprint = request.mak.public_key.thumbprint();
    let input = MakAttestInput {
        console_url: &console_url,
        enrollment_id: &enrollment_id,
        proof_nonce: &nonce,
        device_key_thumbprint: &device_thumbprint,
        mak_thumbprint: &mak_thumbprint,
    };
    if !verify_mak_attest(&request, &input)
        || !verify_mak_attest_authorisation(
            &device_key,
            &request,
            &console_url,
            &enrollment_id,
            &nonce,
        )
    {
        return refusal(StatusCode::UNAUTHORIZED, "machine_attestation_failed");
    }
    let Ok(mut seen) = shared.seen.lock() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    seen.attest_bodies
        .push(serde_json::from_slice(&raw).unwrap_or(Value::Null));
    if let Some(status) = seen.attest_fault.take() {
        return refusal(status, "machine_attestation_failed");
    }
    if seen
        .mak_thumbprint
        .as_ref()
        .is_some_and(|current| *current != mak_thumbprint)
        && request.replace != Some(true)
    {
        return refusal(StatusCode::CONFLICT, "mak_already_registered");
    }
    seen.mak_thumbprint = Some(mak_thumbprint.clone());
    seen.user_key.mak = Some(request.mak.public_key.clone());
    if std::mem::take(&mut seen.attest_answer_lost) {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    drop(seen);
    let body = json!({
        "v": 1,
        "enrollmentId": enrollment_id,
        "makThumbprint": mak_thumbprint,
        "registeredAt": issued_at(),
    })
    .to_string();
    signed_with(
        StatusCode::OK,
        &Envelope {
            typ: "enrollment",
            version: "machine-attestation-v1",
            user_id: &enrollment_id,
            nonce: Some(&nonce),
            audience: &device_thumbprint,
            ttl: 300,
        },
        body,
    )
}

fn bearer_of(headers: &HeaderMap) -> Option<String> {
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_string)
}

pub fn device_cert(user_key_id: &str, user_key_pub: &str, binding: &str) -> (String, String) {
    let user_key_thumbprint = thumbprint(user_key_pub).unwrap_or_default();
    let now = crate::clock::now_ms() / 1000;
    let not_after = chrono::DateTime::from_timestamp(i64::try_from(now + 3600).unwrap_or(0), 0)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default();
    let attested_at = if binding == "machine_attested" {
        Value::from(issued_at())
    } else {
        Value::Null
    };
    let raw = json!({
        "v": 1,
        "userKeyId": user_key_id,
        "userKeyPub": user_key_pub,
        "userKeyThumbprint": user_key_thumbprint,
        "enrollmentId": ENROLLMENT,
        "deviceKeyThumbprint": user_key_thumbprint,
        "binding": binding,
        "attestedAt": attested_at,
        "notAfter": not_after,
    })
    .to_string();
    let envelope = super::envelope_for(
        &Envelope {
            typ: "device_cert",
            version: "device-cert-v1",
            user_id: SUBJECT,
            nonce: None,
            audience: "gateway",
            ttl: 3600,
        },
        &raw,
    );
    let signature = super::sign_envelope(&envelope);
    (
        crate::enrollment::schema::protocol::encode(raw.as_bytes()),
        signature,
    )
}

fn machine_notice(request: &RegisterRequest) -> Response {
    let audience = thumbprint(request.user_key_pub.as_ref()).unwrap_or_default();
    let notice_id = registration_notice_key_id(&audience);
    let body = json!({
        "v": 2,
        "code": "enrollment_revoked",
        "scope": "machine",
        "enrollment": {"state": "revoked", "enrollmentId": ENROLLMENT},
        "userKeyId": notice_id,
        "reregister": false,
        "revokedAt": "2027-01-15T07:00:00.000Z",
    })
    .to_string();
    signed_refusal(
        &Envelope {
            typ: "revocation",
            version: "revocation-v2",
            user_id: &notice_id,
            nonce: Some(request.nonce.as_ref()),
            audience: &audience,
            ttl: 300,
        },
        &body,
    )
}

async fn register(State(shared): State<Shared>, headers: HeaderMap, raw: Bytes) -> Response {
    let slow = shared.seen.lock().is_ok_and(|mut seen| {
        seen.user_key.arrived += 1;
        seen.user_key.mode == UserKeyMode::Slow
    });
    if slow {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    }
    let Some(bearer) = bearer_of(&headers) else {
        return refusal(StatusCode::UNAUTHORIZED, "authentication_failed");
    };
    let Ok(request) = serde_json::from_slice::<RegisterRequest>(&raw) else {
        return refusal(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Ok(mut seen) = shared.seen.lock() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    seen.user_key
        .registrations
        .push(serde_json::from_slice(&raw).unwrap_or(Value::Null));
    seen.user_key.bearers.push(bearer.clone());
    let mode = seen.user_key.mode;
    let mak = seen.user_key.mak.clone();
    let hash = ath(&bearer).unwrap_or_default();
    if !verify_register_proof(&request, &hash) {
        return refusal(StatusCode::UNAUTHORIZED, "user_key_failed");
    }
    let binding = match (request.mak_cosign.as_ref(), mak.as_ref()) {
        (None, _) => "asserted",
        (Some(_), Some(mak)) if verify_mak_cosign(mak, &request, &hash) => "machine_attested",
        (Some(_), _) => return refusal(StatusCode::UNAUTHORIZED, "user_key_failed"),
    };
    match mode {
        UserKeyMode::Accept | UserKeyMode::Slow => {}
        UserKeyMode::Blocked => return refusal(StatusCode::FORBIDDEN, "user_key_blocked"),
        UserKeyMode::CapReached => return refusal(StatusCode::CONFLICT, "user_key_cap_reached"),
        UserKeyMode::NotFound => return StatusCode::NOT_FOUND.into_response(),
        UserKeyMode::Unavailable => {
            return refusal(StatusCode::SERVICE_UNAVAILABLE, "user_key_unavailable");
        }
        UserKeyMode::MachineRevoked => return machine_notice(&request),
    }
    let user_key_id = REGISTERED_KEY_ID.to_string();
    seen.user_key.keys.insert(
        user_key_id.clone(),
        request.user_key_pub.as_ref().to_string(),
    );
    drop(seen);
    let (cert_body, cert_signature) =
        device_cert(&user_key_id, request.user_key_pub.as_ref(), binding);
    let attested_at = if binding == "machine_attested" {
        Value::from(issued_at())
    } else {
        Value::Null
    };
    let body = json!({
        "v": 1,
        "userKeyId": user_key_id,
        "enrollmentId": ENROLLMENT,
        "binding": binding,
        "attestedAt": attested_at,
        "supersedes": null,
        "deviceCert": {"body": cert_body, "signature": cert_signature},
        "issuedAt": issued_at(),
    })
    .to_string();
    let audience = thumbprint(request.user_key_pub.as_ref()).unwrap_or_default();
    signed_with(
        StatusCode::OK,
        &Envelope {
            typ: "user_key",
            version: "user-key-v1",
            user_id: &user_key_id,
            nonce: Some(request.nonce.as_ref()),
            audience: &audience,
            ttl: 300,
        },
        body,
    )
}

#[cfg(test)]
async fn relinquish(State(shared): State<Shared>, headers: HeaderMap, raw: Bytes) -> Response {
    let lookup = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let ProofHeaders::UserKey { proof, .. } = read_proof_headers(lookup, ProofPurpose::Relinquish)
    else {
        return refusal(StatusCode::UNAUTHORIZED, "device_proof_failed");
    };
    let Ok(mut seen) = shared.seen.lock() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(public_key) = seen.user_key.keys.get(proof.user_key_id.as_ref()).cloned() else {
        return refusal(StatusCode::UNAUTHORIZED, "device_proof_failed");
    };
    let unsigned = UnsignedUserKeyProof {
        enrollment_id: proof.enrollment_id.as_ref(),
        user_key_id: proof.user_key_id.as_ref(),
        ts: u64::from(proof.ts),
        nonce: proof.nonce.as_ref(),
    };
    if !verify_user_key_proof(
        &public_key,
        ProofPurpose::Relinquish,
        &unsigned,
        "",
        proof.signature.as_ref(),
    ) {
        return refusal(StatusCode::UNAUTHORIZED, "device_proof_failed");
    }
    let body: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    seen.user_key
        .relinquished
        .push((proof.user_key_id.as_ref().to_string(), body));
    Json(json!({"data": {"state": "revoked", "userKeyId": proof.user_key_id.as_ref()}}))
        .into_response()
}

pub fn routes() -> Router<Shared> {
    with_relinquish(Router::new().route(REGISTER_PATH, post(register)))
}

#[cfg(test)]
fn with_relinquish(router: Router<Shared>) -> Router<Shared> {
    router.route(RELINQUISH_PATH, post(relinquish))
}

#[cfg(not(test))]
fn with_relinquish(router: Router<Shared>) -> Router<Shared> {
    router
}
