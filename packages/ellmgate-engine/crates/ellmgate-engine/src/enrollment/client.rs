use std::time::Duration;

use super::protocol::{
    ClientProofInput, DeviceSigningKey, EnrollmentKey, EnrollmentToken, ProofPurpose,
    compute_client_proof, derive_enrollment_key, new_nonce, proof_headers, thumbprint,
};
use super::schema::protocol::{
    AgentVersion, Arch, ConsoleUrlText, EnrollRequest, Hostname, Mac, Nonce, Platform,
    RawPublicKey, Reported, UnenrollResponse, UnenrollState, Version1, is_rfc1123_hostname,
};
use super::schema::user_key::{
    Ed25519PublicKey, EnrollRequestV2, MakProtection, MakPublicKey, RegisterReported, Version2,
};
use super::schema::wire::Uuid;
use super::user_key_protocol::{ClientProofV2Input, MakPossessionInput, compute_client_proof_v2};
use super::user_key_sign::{MakSign, build_mak_offer};
use super::verify::{
    EnrollContext, VerifiedEnrollment, VerifyFailure, verify_enrollment, verify_enrollment_v2,
};
use crate::config_signature::{PublicKey, SIGNATURE_HEADER};

pub(crate) const ENROLL_PATH: &str = "/api/v1/device/enrollments";
pub(crate) const UNENROLL_PATH: &str = "/api/v1/device/unenrollments";
pub(crate) const MACHINE_ATTESTATION_PATH: &str = "/api/v1/device/machine-attestations";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
pub(crate) const MAX_RETRY_AFTER_SECONDS: u64 = 60 * 60;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EnrollError {
    Refused,
    Unavailable { retry_after: Option<u64> },
    Verification(VerifyFailure),
    InsecureConsole,
    Internal,
}

impl EnrollError {
    pub fn reason(self) -> &'static str {
        match self {
            Self::Refused => "refused",
            Self::Unavailable { .. } => "unavailable",
            Self::Verification(failure) => failure.as_str(),
            Self::InsecureConsole => "insecure_console",
            Self::Internal => "internal",
        }
    }
}

pub fn configured(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    builder
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
}

pub(crate) fn http_client() -> Option<reqwest::Client> {
    configured(crate::network_proxy::builder().ok()?)
        .build()
        .ok()
}

fn is_loopback_host(host: &str) -> bool {
    host == "localhost"
        || host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

pub(crate) fn transport_allowed(console_url: &str) -> bool {
    let Ok(url) = url::Url::parse(console_url) else {
        return false;
    };
    match url.scheme() {
        "https" => true,
        "http" => cfg!(debug_assertions) && url.host_str().is_some_and(is_loopback_host),
        _ => false,
    }
}

pub(in crate::enrollment) fn current_platform() -> Option<Platform> {
    if cfg!(target_os = "windows") {
        Some(Platform::Windows)
    } else if cfg!(target_os = "macos") {
        Some(Platform::Macos)
    } else if cfg!(target_os = "linux") {
        Some(Platform::Linux)
    } else {
        None
    }
}

fn current_arch() -> Option<Arch> {
    if cfg!(target_arch = "x86_64") {
        Some(Arch::X64)
    } else if cfg!(target_arch = "aarch64") {
        Some(Arch::Arm64)
    } else {
        None
    }
}

pub(in crate::enrollment) fn reported_device() -> Option<Reported> {
    let hostname = crate::host_identity::resolve_hostname().to_ascii_lowercase();
    if !is_rfc1123_hostname(&hostname) {
        return None;
    }
    Some(Reported {
        hostname: Hostname::try_from(hostname).ok()?,
        platform: current_platform()?,
        arch: current_arch(),
        agent_version: agent_version(),
    })
}

pub(in crate::enrollment) fn agent_version() -> Option<AgentVersion> {
    AgentVersion::try_from(ellmgate_product_version::current().to_string()).ok()
}

pub(in crate::enrollment) fn reported_platform() -> Option<RegisterReported> {
    Some(RegisterReported {
        platform: current_platform()?,
        agent_version: agent_version(),
    })
}

pub(crate) struct EnrollAttempt<'a> {
    pub(crate) console_url: &'a str,
    pub(crate) token: &'a EnrollmentToken,
    pub(crate) device: &'a DeviceSigningKey,
    pub(crate) pinned_keys: &'a [PublicKey],
    pub(crate) expected_deployment: Option<&'a str>,
    pub(in crate::enrollment) reported: Option<Reported>,
}

pub(in crate::enrollment) struct MakAttempt<'a> {
    pub(in crate::enrollment) public: &'a MakPublicKey,
    pub(in crate::enrollment) protection: MakProtection,
    pub(in crate::enrollment) sign: MakSign<'a>,
}

struct Prepared {
    body: Vec<u8>,
    nonce: String,
    thumbprint: String,
}

fn bounded_body<T: serde::Serialize>(request: &T) -> Option<Vec<u8>> {
    let body = serde_json::to_vec(request).ok()?;
    (body.len() <= MAX_REQUEST_BYTES).then_some(body)
}

fn prepare(attempt: &EnrollAttempt<'_>, key: &super::protocol::EnrollmentKey) -> Option<Prepared> {
    let nonce = new_nonce()?;
    let device_key_pub = attempt.device.public_key();
    let client_proof = compute_client_proof(
        key,
        &ClientProofInput {
            console_url: attempt.console_url,
            nonce: &nonce,
            device_key_pub: &device_key_pub,
        },
    )?;
    let request = EnrollRequest {
        v: Version1,
        token_id: Uuid::try_from(attempt.token.token_id().to_string()).ok()?,
        console_url: ConsoleUrlText::try_from(attempt.console_url.to_string()).ok()?,
        nonce: Nonce::try_from(nonce.clone()).ok()?,
        device_key_pub: RawPublicKey::try_from(device_key_pub.clone()).ok()?,
        client_proof: Mac::try_from(client_proof).ok()?,
        reported: attempt.reported.clone(),
    };
    Some(Prepared {
        body: bounded_body(&request)?,
        nonce,
        thumbprint: thumbprint(&device_key_pub)?,
    })
}

fn prepare_v2(
    attempt: &EnrollAttempt<'_>,
    key: &EnrollmentKey,
    mak: &MakAttempt<'_>,
) -> Option<Prepared> {
    let nonce = new_nonce()?;
    let device_key_pub = attempt.device.public_key();
    let mak_thumbprint = mak.public.thumbprint();
    let client_proof = compute_client_proof_v2(
        key,
        &ClientProofV2Input {
            console_url: attempt.console_url,
            nonce: &nonce,
            device_key_pub: &device_key_pub,
            mak_thumbprint: Some(&mak_thumbprint),
            mak_protection: Some(mak.protection.as_str()),
        },
    )?;
    let offer = build_mak_offer(
        &MakPossessionInput {
            console_url: attempt.console_url,
            nonce: &nonce,
            device_key_pub: &device_key_pub,
            mak_thumbprint: &mak_thumbprint,
        },
        mak.public,
        mak.protection,
        mak.sign,
    )?;
    let request = EnrollRequestV2 {
        v: Version2,
        token_id: Uuid::try_from(attempt.token.token_id().to_string()).ok()?,
        console_url: ConsoleUrlText::try_from(attempt.console_url.to_string()).ok()?,
        nonce: Nonce::try_from(nonce.clone()).ok()?,
        device_key_pub: Ed25519PublicKey::try_from(device_key_pub.clone()).ok()?,
        mak: Some(offer),
        client_proof: Mac::try_from(client_proof).ok()?,
        reported: attempt.reported.clone(),
    };
    Some(Prepared {
        body: bounded_body(&request)?,
        nonce,
        thumbprint: thumbprint(&device_key_pub)?,
    })
}

pub(in crate::enrollment) fn body_code(body: &str) -> Option<String> {
    ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())
        .map(|refusal| refusal.error.code)
}

pub(in crate::enrollment) fn body_detail(body: &str, field: &str) -> Option<String> {
    ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())?
        .error
        .details?
        .get(field)?
        .as_str()
        .map(str::to_string)
}

pub(crate) async fn bounded_text(mut response: reqwest::Response) -> Option<String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_RESPONSE_BYTES {
            return None;
        }
    }
    String::from_utf8(body).ok()
}

fn http_date_seconds(value: &str) -> Option<i64> {
    if let Some(imf) = value.strip_suffix(" GMT")
        && imf.len() == 25
    {
        return chrono::DateTime::parse_from_rfc2822(value)
            .ok()
            .map(|date| date.timestamp());
    }
    ["%A, %d-%b-%y %H:%M:%S GMT", "%a %b %e %H:%M:%S %Y"]
        .iter()
        .find_map(|format| chrono::NaiveDateTime::parse_from_str(value, format).ok())
        .map(|date| date.and_utc().timestamp())
}

pub(crate) fn parse_retry_after(value: &str, now_seconds: u64) -> Option<u64> {
    let trimmed = value.trim();
    let seconds = if !trimmed.is_empty() && trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        trimmed.parse::<u64>().unwrap_or(u64::MAX)
    } else {
        let at = http_date_seconds(trimmed)?;
        u64::try_from(at).unwrap_or(0).saturating_sub(now_seconds)
    };
    Some(seconds.min(MAX_RETRY_AFTER_SECONDS))
}

fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_retry_after(value, now_seconds()))
}

pub(crate) fn classify_status(status: u16, retry: Option<u64>) -> EnrollError {
    match status {
        400 | 401 | 403 | 404 | 409 | 410 | 422 => EnrollError::Refused,
        429 | 503 => EnrollError::Unavailable { retry_after: retry },
        _ => EnrollError::Unavailable { retry_after: None },
    }
}

fn now_seconds() -> u64 {
    crate::clock::now_ms() / 1000
}

async fn send(
    http: &reqwest::Client,
    console_url: &str,
    body: Vec<u8>,
) -> Result<(Option<String>, String), EnrollError> {
    let response = crate::house_headers::house(http.post(format!("{console_url}{ENROLL_PATH}")))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| EnrollError::Unavailable { retry_after: None })?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(classify_status(status, retry_after(response.headers())));
    }
    let header = response
        .headers()
        .get(SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let raw = bounded_text(response)
        .await
        .ok_or(EnrollError::Unavailable { retry_after: None })?;
    Ok((header, raw))
}

fn context<'a>(
    attempt: &'a EnrollAttempt<'a>,
    prepared: &'a Prepared,
    key: &'a EnrollmentKey,
) -> EnrollContext<'a> {
    EnrollContext {
        console_url: attempt.console_url,
        nonce: &prepared.nonce,
        device_thumbprint: &prepared.thumbprint,
        key,
        pinned_keys: attempt.pinned_keys,
        expected_deployment: attempt.expected_deployment,
        now_seconds: now_seconds(),
    }
}

pub(crate) async fn enroll(
    http: &reqwest::Client,
    attempt: &EnrollAttempt<'_>,
) -> Result<VerifiedEnrollment, EnrollError> {
    if !transport_allowed(attempt.console_url) {
        return Err(EnrollError::InsecureConsole);
    }
    let key = derive_enrollment_key(attempt.token).ok_or(EnrollError::Internal)?;
    let prepared = prepare(attempt, &key).ok_or(EnrollError::Internal)?;
    let (header, raw) = send(http, attempt.console_url, prepared.body.clone()).await?;
    verify_enrollment(header.as_deref(), &raw, &context(attempt, &prepared, &key))
        .map_err(EnrollError::Verification)
}

#[cfg(target_os = "linux")]
pub struct PinnedAttempt<'a> {
    pub console_url: &'a str,
    pub token: &'a EnrollmentToken,
    pub device: &'a DeviceSigningKey,
    pub pinned_keys: &'a [PublicKey],
    pub expected_deployment: &'a str,
}

#[cfg(target_os = "linux")]
pub async fn enroll_pinned(
    http: &reqwest::Client,
    attempt: &PinnedAttempt<'_>,
) -> Result<VerifiedEnrollment, EnrollError> {
    enroll(
        http,
        &EnrollAttempt {
            console_url: attempt.console_url,
            token: attempt.token,
            device: attempt.device,
            pinned_keys: attempt.pinned_keys,
            expected_deployment: Some(attempt.expected_deployment),
            reported: reported_device(),
        },
    )
    .await
}

pub(in crate::enrollment) async fn enroll_v2(
    http: &reqwest::Client,
    attempt: &EnrollAttempt<'_>,
    mak: &MakAttempt<'_>,
) -> Result<VerifiedEnrollment, EnrollError> {
    if !transport_allowed(attempt.console_url) {
        return Err(EnrollError::InsecureConsole);
    }
    let key = derive_enrollment_key(attempt.token).ok_or(EnrollError::Internal)?;
    let prepared = prepare_v2(attempt, &key, mak).ok_or(EnrollError::Internal)?;
    let (header, raw) = send(http, attempt.console_url, prepared.body.clone()).await?;
    let mak_thumbprint = mak.public.thumbprint();
    verify_enrollment_v2(
        header.as_deref(),
        &raw,
        &context(attempt, &prepared, &key),
        Some(&mak_thumbprint),
    )
    .map_err(EnrollError::Verification)
}

#[derive(Debug)]
pub(in crate::enrollment) struct ConsoleReply {
    pub(in crate::enrollment) status: u16,
    pub(in crate::enrollment) header: Option<String>,
    pub(in crate::enrollment) body: String,
}

pub(in crate::enrollment) struct ConsoleRequest<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) path: &'a str,
    pub(in crate::enrollment) headers: &'a [(&'static str, String)],
    pub(in crate::enrollment) bearer: Option<&'a str>,
    pub(in crate::enrollment) body: Vec<u8>,
}

pub(in crate::enrollment) async fn post_json(
    http: &reqwest::Client,
    request: ConsoleRequest<'_>,
) -> Result<ConsoleReply, EnrollError> {
    if !transport_allowed(request.console_url) {
        return Err(EnrollError::InsecureConsole);
    }
    if request.body.len() > MAX_REQUEST_BYTES {
        return Err(EnrollError::Internal);
    }
    let mut builder =
        crate::house_headers::house(http.post(format!("{}{}", request.console_url, request.path)))
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(request.body);
    for (name, value) in request.headers {
        builder = builder.header(*name, value);
    }
    if let Some(bearer) = request.bearer {
        builder = builder.bearer_auth(bearer);
    }
    let response = builder
        .send()
        .await
        .map_err(|_| EnrollError::Unavailable { retry_after: None })?;
    let status = response.status().as_u16();
    let header = response
        .headers()
        .get(SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = bounded_text(response)
        .await
        .ok_or(EnrollError::Unavailable { retry_after: None })?;
    Ok(ConsoleReply {
        status,
        header,
        body,
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum UnenrollOutcome {
    Unenrolled,
    AlreadyRevoked,
}

pub(crate) async fn notify_unenroll(
    http: &reqwest::Client,
    console_url: &str,
    device: &DeviceSigningKey,
    enrollment_id: &str,
) -> Result<UnenrollOutcome, EnrollError> {
    if !transport_allowed(console_url) {
        return Err(EnrollError::InsecureConsole);
    }
    let proof = device
        .sign_fresh(ProofPurpose::Unenroll, enrollment_id, now_seconds())
        .ok_or(EnrollError::Internal)?;
    let mut request =
        crate::house_headers::house(http.post(format!("{console_url}{UNENROLL_PATH}")))
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .body("{}");
    for (name, value) in proof_headers(&proof) {
        request = request.header(name, value);
    }
    let response = request
        .send()
        .await
        .map_err(|_| EnrollError::Unavailable { retry_after: None })?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(classify_status(status, retry_after(response.headers())));
    }
    let raw = bounded_text(response)
        .await
        .ok_or(EnrollError::Unavailable { retry_after: None })?;
    let parsed = serde_json::from_str::<UnenrollResponse>(&raw)
        .map_err(|_| EnrollError::Internal)?
        .data;
    if parsed.enrollment_id.as_ref() != enrollment_id {
        return Err(EnrollError::Internal);
    }
    Ok(match parsed.state {
        UnenrollState::Unenrolled => UnenrollOutcome::Unenrolled,
        UnenrollState::Revoked => UnenrollOutcome::AlreadyRevoked,
    })
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
