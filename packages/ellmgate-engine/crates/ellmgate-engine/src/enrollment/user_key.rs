use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use ellmgate_engine_api::enrollment::EnrollmentUserKeyStatus;
use ellmgate_local_storage::SecureStore;

use super::anchor::TrustAnchor;
use super::api_status::api_user_key;
use super::client::reported_platform;
use super::console::AdminConsole;
use super::local_state::{load_device_key, load_revoked, read_anchor};
use super::managed::{apply_machine_revocation, run_blocking};
use super::protocol::{DeviceSigningKey, new_nonce, thumbprint};
use super::record::{RecordSource, VerifiedRecord};
use super::reroot::{EngineEffects, RerootEffects};
use super::schema::status::{RawUserKeyStatus, UserKeyBinding, UserKeyState, UserKeyStatus};
use super::schema::user_key::{Binding, OsAccount, RegisterRequest, RegisterResponse};
use super::schema::wire::Uuid;
use super::user_key_client::{RegisterReply, register};
use super::user_key_env::{UserKeyEnv, system_env};
use super::user_key_protocol::{RegisterFields, ath, os_account};
use super::user_key_sign::{build_register_request, registration_notice_key_id};
use super::user_key_store::{
    Backoff, BackoffState, UserKey, clear_backoff, load, load_backoff, save, save_backoff,
    subject_hash,
};
use super::user_key_verify::{
    RegisterContext, RevocationV2Context, verify_register_response, verify_revocation_v2,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Registration {
    NotApplicable,
    Present,
    Registered,
    Deferred(&'static str),
    Backoff(BackoffState),
    MachineRevoked,
    Failed(&'static str),
}

impl Registration {
    pub(crate) fn has_key(self) -> bool {
        matches!(self, Self::Present | Self::Registered)
    }
}

struct Applicable {
    store: SecureStore,
    record: VerifiedRecord,
    anchor: TrustAnchor,
}

fn applicable(
    env: &dyn UserKeyEnv,
    store: SecureStore,
    console: &AdminConsole,
) -> Result<Option<Applicable>, ()> {
    let Some(record) = env
        .machine_record(console)
        .verified()
        .filter(|record| record.source == RecordSource::Machine)
    else {
        return Ok(None);
    };
    if load_device_key(&store, console).map_err(|_| ())?.is_some() {
        return Ok(None);
    }
    let Some(anchor) = read_anchor(&store, console)
        .map_err(|_| ())?
        .filter(|anchor| anchor.deployment_id.as_deref() == Some(record.deployment_id.as_str()))
    else {
        return Ok(None);
    };
    Ok(Some(Applicable {
        store,
        record,
        anchor,
    }))
}

struct Prepared {
    store: SecureStore,
    record: VerifiedRecord,
    anchor: TrustAnchor,
    key: DeviceSigningKey,
    os_account: OsAccount,
    request: RegisterRequest,
    subject_hash: Option<String>,
}

enum Preparation {
    Done(Registration),
    Ready(Box<Prepared>),
}

fn binding_reason(env: &dyn UserKeyEnv, attested: bool, document: bool) -> &'static str {
    if attested {
        "machine_attested"
    } else if !env.mak().supported() {
        "platform"
    } else if document {
        "mak_unavailable"
    } else {
        "no_mak"
    }
}

struct Identity {
    bearer_hash: String,
    subject_hash: Option<String>,
    subject: Option<String>,
}

fn present(
    applicable: &Applicable,
    console: &AdminConsole,
    key: &UserKey,
    subject: Option<&str>,
    now: u64,
) -> Registration {
    if let Some(subject) = subject
        && let Some(value) = super::device_cert::take_held(console.url(), &key.user_key_id)
    {
        super::device_cert::accept(
            &value,
            &super::device_cert::CertInputs {
                anchor: &applicable.anchor,
                subject,
                user_key_id: &key.user_key_id,
                key: &key.key,
                now_seconds: now,
            },
        );
    }
    Registration::Present
}

fn prepare(
    env: &dyn UserKeyEnv,
    store: SecureStore,
    console: &AdminConsole,
    identity: &Identity,
) -> Preparation {
    let bearer_hash = identity.bearer_hash.as_str();
    let subject_hash = identity.subject_hash.clone();
    let applicable = match applicable(env, store, console) {
        Ok(Some(applicable)) => applicable,
        Ok(None) => return Preparation::Done(Registration::NotApplicable),
        Err(()) => return Preparation::Done(Registration::Failed("store")),
    };
    let now = env.now_seconds();
    let enrollment_id = applicable.record.enrollment_id.clone();
    match load_revoked(&applicable.store, console) {
        Ok(Some(marker)) if marker.enrollment_id.as_ref() == enrollment_id => {
            return Preparation::Done(Registration::MachineRevoked);
        }
        Ok(_) => {}
        Err(_) => return Preparation::Done(Registration::Failed("store")),
    }
    match load(&applicable.store, console) {
        Ok(Some(key))
            if key.enrollment_id == enrollment_id
                && subject_hash
                    .as_deref()
                    .is_none_or(|hash| key.subject_hash == hash) =>
        {
            return Preparation::Done(present(
                &applicable,
                console,
                &key,
                identity.subject.as_deref(),
                now,
            ));
        }
        Ok(_) => {}
        Err(_) => return Preparation::Done(Registration::Failed("store")),
    }
    let Applicable {
        store,
        record,
        anchor,
    } = applicable;
    if let Ok(Some(backoff)) = load_backoff(&store, console)
        && backoff.applies(
            &enrollment_id,
            subject_hash.as_deref().unwrap_or_default(),
            now,
        )
    {
        return Preparation::Done(Registration::Backoff(backoff.state));
    }
    let Some(salt) = env.user_keys(&enrollment_id).valid() else {
        return Preparation::Done(Registration::Deferred("no_salt"));
    };
    let Some(principal) = env.os_principal() else {
        return Preparation::Done(Registration::Deferred("os_account"));
    };
    let (Some(account), Some(key), Some(nonce)) = (
        os_account(salt.os_account_salt.as_ref(), &enrollment_id, &principal)
            .and_then(|value| OsAccount::try_from(value).ok()),
        DeviceSigningKey::generate(),
        new_nonce(),
    ) else {
        return Preparation::Done(Registration::Failed("internal"));
    };
    let user_key_pub = key.public_key();
    let fields = RegisterFields {
        console_url: console.url(),
        enrollment_id: &enrollment_id,
        user_key_pub: &user_key_pub,
        os_account: account.as_ref(),
        ts: now,
        nonce: &nonce,
    };
    let document = env.attestation(&enrollment_id).valid();
    let attested = document.as_ref().and_then(|document| {
        let sign = |message: &[u8]| {
            env.mak()
                .sign(
                    &document.key_name,
                    document.provider,
                    document.mak_thumbprint.as_ref(),
                    message,
                )
                .ok()
        };
        build_register_request(&key, &fields, bearer_hash, Some(&sign), reported_platform())
    });
    let reason = binding_reason(env, attested.is_some(), document.is_some());
    let Some(request) = attested
        .or_else(|| build_register_request(&key, &fields, bearer_hash, None, reported_platform()))
    else {
        return Preparation::Done(Registration::Failed("internal"));
    };
    tracing::info!(
        event = "user_key",
        outcome = "registering",
        binding = if request.mak_cosign.is_some() {
            "machine_attested"
        } else {
            "asserted"
        },
        reason,
        "registering a per-user device key with the admin console"
    );
    Preparation::Ready(Box::new(Prepared {
        store,
        record,
        anchor,
        key,
        os_account: account,
        request,
        subject_hash,
    }))
}

fn backoff(prepared: &Prepared, console: &AdminConsole, state: BackoffState, now: u64) {
    let Ok(enrollment_id) = Uuid::try_from(prepared.record.enrollment_id.clone()) else {
        return;
    };
    let entry = Backoff {
        state,
        enrollment_id,
        subject_hash: prepared.subject_hash.clone().unwrap_or_default(),
        until: now.saturating_add(state.seconds()),
    };
    if save_backoff(&prepared.store, console, &entry).is_err() {
        tracing::warn!(
            event = "user_key",
            outcome = "backoff_unstored",
            "a user key registration back-off could not be stored"
        );
    }
}

fn certified_subject_hash(
    anchor: &TrustAnchor,
    console: &AdminConsole,
    response: &RegisterResponse,
    now: u64,
) -> Option<String> {
    let certified =
        super::user_key_verify::device_cert_identity(&response.device_cert_value(), anchor, now)?;
    subject_hash(&crate::storage::StorageBinding {
        tenant_id: certified.tenant_id,
        issuer: console.url().to_string(),
        subject: certified.user_id,
    })
}

fn registered(
    prepared: Prepared,
    console: &AdminConsole,
    header: Option<&str>,
    body: &str,
    subject: Option<&str>,
    session: u64,
    now: u64,
) -> Registration {
    let Some(user_key_thumbprint) = thumbprint(&prepared.key.public_key()) else {
        return Registration::Failed("internal");
    };
    let Some(response) = verify_register_response(
        header,
        body,
        &RegisterContext {
            anchor: &prepared.anchor,
            nonce: prepared.request.nonce.as_ref(),
            user_key_thumbprint: &user_key_thumbprint,
            enrollment_id: &prepared.record.enrollment_id,
            now_seconds: now,
        },
    ) else {
        tracing::warn!(
            event = "user_key",
            outcome = "unverified",
            "a user key registration response could not be verified; nothing was stored"
        );
        return Registration::Failed("unverified");
    };
    let Some(subject_hash) = prepared
        .subject_hash
        .clone()
        .or_else(|| certified_subject_hash(&prepared.anchor, console, &response, now))
    else {
        tracing::warn!(
            event = "user_key",
            outcome = "unverified",
            "the registration certificate names no verifiable identity; nothing was stored"
        );
        return Registration::Failed("unverified");
    };
    let key = UserKey {
        enrollment_id: prepared.record.enrollment_id.clone(),
        user_key_id: response.user_key_id().to_string(),
        subject_hash,
        os_account: prepared.os_account.clone(),
        binding: response.binding(),
        attested_at: response.attested_at().cloned(),
        key: prepared.key,
    };
    if save(&prepared.store, console, &key).is_err() {
        return Registration::Failed("store");
    }
    if clear_backoff(&prepared.store, console).is_err() {
        tracing::warn!(
            event = "user_key",
            outcome = "backoff_uncleared",
            "a stale user key registration back-off could not be removed"
        );
    }
    super::managed_user_key::clear_reregistration();
    match subject {
        _ if super::device_cert::session() != session => tracing::info!(
            event = "user_key",
            outcome = "session_ended",
            "the session ended while the key was registered; its certificate is not kept"
        ),
        Some(subject) => {
            super::device_cert::accept(
                &response.device_cert_value(),
                &super::device_cert::CertInputs {
                    anchor: &prepared.anchor,
                    subject,
                    user_key_id: &key.user_key_id,
                    key: &key.key,
                    now_seconds: now,
                },
            );
        }
        None => super::device_cert::hold(
            console.url(),
            &key.user_key_id,
            response.device_cert_value(),
        ),
    }
    tracing::info!(
        event = "user_key",
        outcome = "registered",
        binding = if key.binding == Binding::MachineAttested {
            "machine_attested"
        } else {
            "asserted"
        },
        "the per-user device key was registered"
    );
    Registration::Registered
}

fn machine_notice(
    prepared: &Prepared,
    console: &AdminConsole,
    header: Option<&str>,
    body: &str,
    effects: &dyn RerootEffects,
    now: u64,
) -> Registration {
    let Some(audience) = thumbprint(&prepared.key.public_key()) else {
        return Registration::Failed("internal");
    };
    let notice_id = registration_notice_key_id(&audience);
    let Some(signed) = super::verify::signed_notice_of(body) else {
        return Registration::Failed("refused");
    };
    let notice = verify_revocation_v2(
        header,
        &signed,
        &RevocationV2Context {
            anchor: &prepared.anchor,
            proof_nonce: prepared.request.nonce.as_ref(),
            user_key_thumbprint: &audience,
            user_key_id: &notice_id,
            enrollment_id: &prepared.record.enrollment_id,
            now_seconds: now,
        },
    );
    match notice {
        Some(notice) if !notice.is_user_key_scope() => {
            apply_machine_revocation(
                &prepared.store,
                console,
                &prepared.record.enrollment_id,
                notice.revoked_at(),
                effects,
            );
            Registration::MachineRevoked
        }
        _ => Registration::Failed("refused"),
    }
}

pub(in crate::enrollment) struct EnsureRequest<'a> {
    pub(in crate::enrollment) console: &'a AdminConsole,
    pub(in crate::enrollment) bearer: &'a str,
    pub(in crate::enrollment) identity: Option<&'a crate::storage::StorageBinding>,
}

struct Attempt {
    console: AdminConsole,
    bearer: String,
    identity: Identity,
    session: u64,
}

pub(in crate::enrollment) fn flight(console: &AdminConsole) -> Arc<tokio::sync::Mutex<()>> {
    static FLIGHTS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let flights = FLIGHTS.get_or_init(|| Mutex::new(HashMap::new()));
    match flights.lock() {
        Ok(mut flights) => flights
            .entry(console.url().to_string())
            .or_default()
            .clone(),
        Err(_) => Arc::new(tokio::sync::Mutex::new(())),
    }
}

pub(in crate::enrollment) async fn ensure_with(
    env: Arc<dyn UserKeyEnv>,
    effects: Arc<dyn RerootEffects + Send + Sync>,
    http: &reqwest::Client,
    request: EnsureRequest<'_>,
) -> Registration {
    let subject_hash = request.identity.and_then(subject_hash);
    let Some(bearer_hash) = ath(request.bearer) else {
        return Registration::Deferred("bearer");
    };
    let attempt = Attempt {
        console: request.console.clone(),
        bearer: request.bearer.to_string(),
        identity: Identity {
            bearer_hash,
            subject_hash,
            subject: request.identity.map(|identity| identity.subject.clone()),
        },
        session: super::device_cert::session(),
    };
    let gate = flight(request.console);
    let http = http.clone();
    tokio::spawn(async move {
        let _single_flight = gate.lock_owned().await;
        run_attempt(env, effects, &http, attempt).await
    })
    .await
    .unwrap_or(Registration::Failed("internal"))
}

async fn run_attempt(
    env: Arc<dyn UserKeyEnv>,
    effects: Arc<dyn RerootEffects + Send + Sync>,
    http: &reqwest::Client,
    attempt: Attempt,
) -> Registration {
    let Ok(store) = env.store() else {
        return Registration::Failed("store");
    };
    let blocking_env = env.clone();
    let console = attempt.console.clone();
    let identity = attempt.identity;
    let subject = identity.subject.clone();
    let preparation =
        run_blocking(move || prepare(blocking_env.as_ref(), store, &console, &identity)).await;
    let prepared = match preparation {
        Some(Preparation::Ready(prepared)) => prepared,
        Some(Preparation::Done(outcome)) => return outcome,
        None => return Registration::Failed("internal"),
    };
    let reply = register(
        http,
        attempt.console.url(),
        &attempt.bearer,
        &prepared.request,
    )
    .await;
    let console = attempt.console;
    let session = attempt.session;
    let now = env.now_seconds();
    run_blocking(move || match reply {
        RegisterReply::Registered(reply) => registered(
            *prepared,
            &console,
            reply.header.as_deref(),
            &reply.body,
            subject.as_deref(),
            session,
            now,
        ),
        RegisterReply::Notice(reply) => machine_notice(
            &prepared,
            &console,
            reply.header.as_deref(),
            &reply.body,
            effects.as_ref(),
            now,
        ),
        RegisterReply::Blocked => {
            backoff(&prepared, &console, BackoffState::Blocked, now);
            Registration::Backoff(BackoffState::Blocked)
        }
        RegisterReply::CapReached => {
            backoff(&prepared, &console, BackoffState::CapReached, now);
            Registration::Backoff(BackoffState::CapReached)
        }
        RegisterReply::Refused => Registration::Failed("refused"),
        RegisterReply::Unavailable => Registration::Failed("unavailable"),
    })
    .await
    .unwrap_or(Registration::Failed("internal"))
}

pub(crate) async fn ensure(
    http: &reqwest::Client,
    console: &AdminConsole,
    bearer: &str,
    identity: Option<&crate::storage::StorageBinding>,
) -> Registration {
    let outcome = ensure_with(
        system_env(),
        Arc::new(EngineEffects),
        http,
        EnsureRequest {
            console,
            bearer,
            identity,
        },
    )
    .await;
    if let Registration::Failed(reason) | Registration::Deferred(reason) = outcome {
        tracing::info!(
            event = "user_key",
            outcome = "not_registered",
            reason,
            "no per-user device key was registered; requests stay unsigned"
        );
    }
    outcome
}

fn signing_key(store: &SecureStore, console: &AdminConsole) -> Option<(String, DeviceSigningKey)> {
    if let Ok(Some(device)) = load_device_key(store, console) {
        return Some((device.enrollment_id, device.key));
    }
    load(store, console)
        .ok()
        .flatten()
        .map(|key| (key.user_key_id, key.key))
}

pub(crate) async fn refresh_device_cert(
    console: &AdminConsole,
    value: Option<String>,
    subject: Option<String>,
) {
    let (Some(value), Some(subject)) = (value, subject) else {
        return;
    };
    let Ok(store) = crate::config_trust::trust_store() else {
        return;
    };
    let console = console.clone();
    let _ = run_blocking(move || {
        let Ok(Some(anchor)) = read_anchor(&store, &console) else {
            return false;
        };
        let Some((user_key_id, key)) = signing_key(&store, &console) else {
            return false;
        };
        super::device_cert::accept(
            &value,
            &super::device_cert::CertInputs {
                anchor: &anchor,
                subject: &subject,
                user_key_id: &user_key_id,
                key: &key,
                now_seconds: crate::clock::now_ms() / 1000,
            },
        )
    })
    .await;
}

pub(crate) fn device_cert_header(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(super::device_cert::DEVICE_CERT_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn attested_seconds(key: &UserKey) -> Option<u64> {
    super::device_cert::attested_at(&key.user_key_id).or_else(|| {
        key.attested_at.as_ref().and_then(|value| {
            chrono::DateTime::parse_from_rfc3339(value.as_ref())
                .ok()
                .and_then(|time| u64::try_from(time.timestamp()).ok())
        })
    })
}

fn key_status(key: &UserKey, now: u64) -> Option<UserKeyStatus> {
    let binding = match key.binding {
        Binding::MachineAttested => UserKeyBinding::MachineAttested,
        Binding::Asserted => UserKeyBinding::Asserted,
    };
    let attested_age_seconds = (binding == UserKeyBinding::MachineAttested)
        .then(|| attested_seconds(key).map(|at| now.saturating_sub(at)))
        .flatten();
    UserKeyStatus::try_from(RawUserKeyStatus {
        state: UserKeyState::Active,
        binding: Some(binding),
        attested_age_seconds,
    })
    .ok()
}

fn backoff_status(backoff: Option<Backoff>, now: u64) -> Option<UserKeyStatus> {
    let state = match backoff
        .filter(|backoff| now < backoff.until)
        .map(|b| b.state)
    {
        None => UserKeyState::None,
        Some(BackoffState::Blocked) => UserKeyState::Blocked,
        Some(BackoffState::CapReached) => UserKeyState::CapReached,
    };
    UserKeyStatus::try_from(RawUserKeyStatus {
        state,
        binding: None,
        attested_age_seconds: None,
    })
    .ok()
}

pub(in crate::enrollment) fn status_with(
    env: &dyn UserKeyEnv,
    store: &SecureStore,
    console: &AdminConsole,
) -> Option<EnrollmentUserKeyStatus> {
    env.machine_record(console)
        .verified()
        .filter(|record| record.source == RecordSource::Machine)?;
    if load_device_key(store, console).ok()?.is_some() {
        return None;
    }
    let now = env.now_seconds();
    let status = match load(store, console).ok()? {
        Some(key) => key_status(&key, now)?,
        None => backoff_status(load_backoff(store, console).ok()?, now)?,
    };
    Some(api_user_key(status))
}

pub(crate) fn status(
    store: &SecureStore,
    console: &AdminConsole,
) -> Option<EnrollmentUserKeyStatus> {
    status_with(system_env().as_ref(), store, console)
}

#[cfg(test)]
#[path = "user_key_flow_tests.rs"]
mod tests;
