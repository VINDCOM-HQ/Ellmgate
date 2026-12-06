#[cfg(not(any(test, feature = "testing")))]
use std::sync::OnceLock;

use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

use crate::device_api::heartbeat::IssuedDevice;
use crate::enrollment::console::AdminConsole;
use crate::enrollment::console_scoped::{
    Namespaces, forget_console_scoped, read_console_scoped, write_console_scoped,
};

const MAX_DEVICE_ID_LEN: usize = 128;
const MAX_DEVICE_SECRET_LEN: usize = 512;
const STORE_BINDING: &str = "device-credential-v1";
const DEVICE_NAMESPACES: Namespaces = Namespaces {
    current: "device-v2",
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeviceCredential {
    pub id: String,
    pub secret: String,
}

fn valid_part(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.bytes().all(|byte| byte.is_ascii_graphic())
}

impl DeviceCredential {
    fn is_valid(&self) -> bool {
        valid_part(&self.id, MAX_DEVICE_ID_LEN) && valid_part(&self.secret, MAX_DEVICE_SECRET_LEN)
    }
}

pub(crate) fn from_issued(issued: &IssuedDevice) -> Option<DeviceCredential> {
    let credential = DeviceCredential {
        id: issued.id.clone(),
        secret: issued.secret.clone(),
    };
    credential.is_valid().then_some(credential)
}

#[cfg(not(any(test, feature = "testing")))]
fn store() -> anyhow::Result<SecureStore> {
    static STORE: OnceLock<SecureStore> = OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let binding = ellmgate_local_storage::Binding::local(String::from(STORE_BINDING))?;
    let store = crate::storage_recovery::open(
        crate::storage::data_dir().join("device-credential"),
        binding,
        "device-credential",
    )?;
    let _ = STORE.set(store.clone());
    Ok(STORE.get().cloned().unwrap_or(store))
}

#[cfg(any(test, feature = "testing"))]
fn store() -> anyhow::Result<SecureStore> {
    crate::test_store::thread_store("device-credential", STORE_BINDING, [0x3c; 32])
}

pub(crate) fn load(console: &AdminConsole) -> anyhow::Result<Option<DeviceCredential>> {
    read_console_scoped(
        &store()?,
        DEVICE_NAMESPACES,
        console,
        DeviceCredential::is_valid,
    )
}

pub(crate) fn save(console: &AdminConsole, credential: &DeviceCredential) -> anyhow::Result<()> {
    if !credential.is_valid() {
        anyhow::bail!("device credential is malformed");
    }
    write_console_scoped(&store()?, DEVICE_NAMESPACES, console, credential)
}

pub(crate) const CREDENTIAL_INVALID_CODE: &str = "device_credential_invalid";

pub(crate) fn forget(console: &AdminConsole) -> anyhow::Result<()> {
    forget_console_scoped(&store()?, DEVICE_NAMESPACES, console)
}

const REGISTRATION_BACKOFF_BASE: Duration = Duration::from_secs(5 * 60);
const REGISTRATION_BACKOFF_MAX: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct RegistrationBackoff {
    attempts: u32,
    next_allowed: Option<Instant>,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum HeartbeatCredential {
    Present(DeviceCredential),
    Register { attempt: u32 },
    Skip { retry_in: Duration },
}

impl RegistrationBackoff {
    fn delay_after(attempts: u32) -> Duration {
        let doublings = attempts.saturating_sub(1).min(16);
        REGISTRATION_BACKOFF_BASE
            .saturating_mul(1u32 << doublings)
            .min(REGISTRATION_BACKOFF_MAX)
    }

    pub(crate) fn plan(
        self,
        read: anyhow::Result<Option<DeviceCredential>>,
        now: Instant,
    ) -> (Self, HeartbeatCredential) {
        if let Ok(Some(credential)) = read {
            return (Self::default(), HeartbeatCredential::Present(credential));
        }
        if let Some(next_allowed) = self.next_allowed
            && now < next_allowed
        {
            let retry_in = next_allowed - now;
            return (self, HeartbeatCredential::Skip { retry_in });
        }
        let attempts = self.attempts.saturating_add(1);
        let next = Self {
            attempts,
            next_allowed: Some(now + Self::delay_after(attempts)),
        };
        (next, HeartbeatCredential::Register { attempt: attempts })
    }

    pub(crate) fn registered(self) -> Self {
        Self::default()
    }
}

pub(crate) fn rejects_credential(status: u16, body: &str) -> bool {
    status == 403
        && ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())
            .is_some_and(|refusal| refusal.code() == CREDENTIAL_INVALID_CODE)
}

#[cfg(test)]
#[path = "heartbeat_device_tests.rs"]
mod tests;
