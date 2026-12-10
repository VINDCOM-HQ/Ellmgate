use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use super::anchor::TrustAnchor;
use super::protocol::{DeviceSigningKey, new_nonce};
use super::user_key_headers::AssertionInput;
use super::user_key_protocol::ath;
use super::user_key_sign::device_assertion_header;
use super::user_key_verify::{DeviceCertContext, verify_device_cert};

pub const DEVICE_CERT_HEADER: &str = "x-ellmgate-device-cert";
pub const DEVICE_ASSERTION_HEADER: &str = "x-ellmgate-device-assertion";
const MAX_CERT_HEADER_LEN: usize = 24 * 1024;

struct Cached {
    value: String,
    key: DeviceSigningKey,
    user_key_id: String,
    attested_at: Option<u64>,
    expires_at: u64,
}

struct Held {
    console_url: String,
    user_key_id: String,
    value: String,
}

struct CertState {
    cache: Mutex<Option<Cached>>,
    held: Mutex<Option<Held>>,
    session: AtomicU64,
}

impl CertState {
    const fn new() -> Self {
        Self {
            cache: Mutex::new(None),
            held: Mutex::new(None),
            session: AtomicU64::new(0),
        }
    }
}

#[cfg(not(test))]
fn state() -> &'static CertState {
    static STATE: CertState = CertState::new();
    &STATE
}

#[cfg(test)]
mod test_scope {
    use std::cell::Cell;

    use super::CertState;

    thread_local! {
        static SCOPED: Cell<Option<&'static CertState>> = const { Cell::new(None) };
    }

    pub(super) fn state() -> &'static CertState {
        SCOPED.with(|cell| {
            cell.get().unwrap_or_else(|| {
                let fresh: &'static CertState = Box::leak(Box::new(CertState::new()));
                cell.set(Some(fresh));
                fresh
            })
        })
    }

    struct Entered(Option<&'static CertState>);

    impl Drop for Entered {
        fn drop(&mut self) {
            SCOPED.with(|cell| cell.set(self.0));
        }
    }

    pub(crate) fn carried<F, T>(work: F) -> impl FnOnce() -> T + Send + 'static
    where
        F: FnOnce() -> T + Send + 'static,
    {
        let scoped = state();
        move || {
            let _entered = Entered(SCOPED.with(|cell| cell.replace(Some(scoped))));
            work()
        }
    }
}

#[cfg(test)]
pub(crate) use test_scope::carried;
#[cfg(test)]
use test_scope::state;

fn cache() -> &'static Mutex<Option<Cached>> {
    &state().cache
}

pub(crate) fn session() -> u64 {
    state().session.load(Ordering::SeqCst)
}

fn held() -> &'static Mutex<Option<Held>> {
    &state().held
}

pub(crate) fn hold(console_url: &str, user_key_id: &str, value: String) {
    if let Ok(mut slot) = held().lock() {
        *slot = Some(Held {
            console_url: console_url.to_string(),
            user_key_id: user_key_id.to_string(),
            value,
        });
    }
}

pub(crate) fn take_held(console_url: &str, user_key_id: &str) -> Option<String> {
    let mut slot = held().lock().ok()?;
    let matches = slot
        .as_ref()
        .is_some_and(|held| held.console_url == console_url && held.user_key_id == user_key_id);
    if !matches {
        return None;
    }
    slot.take().map(|held| held.value)
}

fn rfc3339_seconds(value: &str) -> Option<u64> {
    let seconds = chrono::DateTime::parse_from_rfc3339(value)
        .ok()?
        .timestamp();
    u64::try_from(seconds).ok()
}

#[derive(Clone, Copy)]
pub(crate) struct CertInputs<'a> {
    pub(crate) anchor: &'a TrustAnchor,
    pub(crate) subject: &'a str,
    pub(crate) user_key_id: &'a str,
    pub(crate) key: &'a DeviceSigningKey,
    pub(crate) now_seconds: u64,
}

pub(crate) fn accept(value: &str, inputs: &CertInputs<'_>) -> bool {
    if value.len() > MAX_CERT_HEADER_LEN {
        return false;
    }
    let Some(cert) = verify_device_cert(
        value,
        &DeviceCertContext {
            anchor: inputs.anchor,
            subject: inputs.subject,
            now_seconds: inputs.now_seconds,
        },
    ) else {
        tracing::warn!(
            event = "device_cert",
            outcome = "unverified",
            "a device certificate from the admin console could not be verified and was ignored"
        );
        return false;
    };
    if cert.user_key_pub() != inputs.key.public_key() || cert.user_key_id() != inputs.user_key_id {
        return false;
    }
    let Some(expires_at) = rfc3339_seconds(cert.not_after()) else {
        return false;
    };
    let cached = Cached {
        value: value.to_string(),
        key: inputs.key.duplicate(),
        user_key_id: inputs.user_key_id.to_string(),
        attested_at: cert.attested_at().and_then(rfc3339_seconds),
        expires_at,
    };
    if let Ok(mut slot) = cache().lock() {
        *slot = Some(cached);
    }
    true
}

pub(crate) fn forget() {
    state().session.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut slot) = cache().lock() {
        *slot = None;
    }
    if let Ok(mut slot) = held().lock() {
        *slot = None;
    }
}

pub(crate) fn forget_certificate() {
    if let Ok(mut slot) = cache().lock() {
        *slot = None;
    }
}

pub(crate) fn attested_at(user_key_id: &str) -> Option<u64> {
    cache().lock().ok().and_then(|slot| {
        slot.as_ref()
            .filter(|cached| cached.user_key_id == user_key_id)
            .and_then(|cached| cached.attested_at)
    })
}

pub(crate) fn assertion_headers(
    method: &str,
    url: &str,
    bearer: &str,
    now_seconds: u64,
) -> Option<[(&'static str, String); 2]> {
    let slot = cache().lock().ok()?;
    let cached = slot
        .as_ref()
        .filter(|cached| now_seconds < cached.expires_at)?;
    let bearer_hash = ath(bearer)?;
    let nonce = new_nonce()?;
    let assertion = device_assertion_header(
        &cached.key,
        &AssertionInput {
            htm: method,
            htu: url,
            ath: &bearer_hash,
        },
        now_seconds,
        &nonce,
    )?;
    Some([
        (DEVICE_CERT_HEADER, cached.value.clone()),
        (DEVICE_ASSERTION_HEADER, assertion),
    ])
}

#[cfg(test)]
pub(crate) fn cache_test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
#[path = "device_cert_tests.rs"]
mod tests;
