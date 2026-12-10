use std::path::Path;

use ellmgate_engine_config::ElevatedExecution;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::GrantCheck;
use crate::config_signature::{TrustAnchor, Typ, VerifyInput, verify_retained};
use crate::provision::MacPurpose;

pub(crate) const GRANT_FILE: &str = "elevated-grant.json";
pub(crate) const GRANT_SIG_FILE: &str = "elevated-grant.json.sig";
const DEFAULT_TTL_HOURS: u64 = 24;
const MAX_TTL_HOURS: u64 = 8760;
const SECONDS_PER_HOUR: u64 = 3600;
const MAX_RECORD_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RetainedTyp {
    Config,
    Bootstrap,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GrantRecord {
    pub(crate) typ: RetainedTyp,
    pub(crate) header: String,
    pub(crate) body: String,
    pub(crate) nonce: Option<String>,
    pub(crate) subject: String,
    pub(crate) device_key_thumbprint: String,
}

pub(crate) struct Retain<'a> {
    pub(crate) typ: RetainedTyp,
    pub(crate) header: Option<&'a str>,
    pub(crate) body: &'a str,
    pub(crate) nonce: &'a str,
    pub(crate) subject: &'a str,
    pub(crate) device_key_thumbprint: Option<&'a str>,
    pub(crate) section: Option<&'a ElevatedExecution>,
}

fn remove(dir: &Path) {
    for name in [GRANT_FILE, GRANT_SIG_FILE] {
        match std::fs::remove_file(dir.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => tracing::warn!(
                event = "elevated_execution",
                outcome = "grant_not_removed",
                %error,
                "a retained elevated execution grant could not be removed"
            ),
        }
    }
}

pub(crate) fn record_for(retain: &Retain<'_>) -> Option<GrantRecord> {
    let section = retain.section.filter(|section| section.grants())?;
    let header = retain.header?;
    let Some(thumbprint) = retain.device_key_thumbprint else {
        tracing::warn!(
            event = "elevated_execution",
            outcome = "grant_unbound",
            "an elevated execution exception arrived on a request no device key proved; it is not used"
        );
        return None;
    };
    if !section.bound_to(retain.subject, thumbprint) {
        tracing::warn!(
            event = "elevated_execution",
            outcome = "grant_binding_mismatch",
            "an elevated execution exception is bound to another device or person; it is not used"
        );
        return None;
    }
    Some(GrantRecord {
        typ: retain.typ,
        header: header.to_string(),
        body: retain.body.to_string(),
        nonce: Some(retain.nonce.to_string()),
        subject: retain.subject.to_string(),
        device_key_thumbprint: thumbprint.to_string(),
    })
}

pub(crate) fn retain(dir: &Path, retain: &Retain<'_>) {
    remove(dir);
    let Some(record) = record_for(retain) else {
        return;
    };
    let Some(key) = crate::local_integrity::key(dir) else {
        return;
    };
    let Ok(content) = serde_json::to_string(&record) else {
        return;
    };
    let Some(mac) = crate::provision::hmac_sign(MacPurpose::ElevatedGrant, &content, &key) else {
        return;
    };
    let written = crate::provision::write_secure_file(&dir.join(GRANT_FILE), &content)
        .and_then(|()| crate::provision::write_secure_file(&dir.join(GRANT_SIG_FILE), &mac));
    if let Err(error) = written {
        tracing::warn!(
            event = "elevated_execution",
            outcome = "grant_not_retained",
            %error,
            "an elevated execution exception could not be kept for offline use"
        );
        remove(dir);
    }
}

fn read_record(dir: &Path) -> Option<GrantRecord> {
    let metadata = std::fs::symlink_metadata(dir.join(GRANT_FILE)).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_RECORD_BYTES {
        return None;
    }
    let content = std::fs::read_to_string(dir.join(GRANT_FILE)).ok()?;
    let mac = std::fs::read_to_string(dir.join(GRANT_SIG_FILE)).ok()?;
    let key = crate::local_integrity::key(dir)?;
    crate::provision::hmac_verify(MacPurpose::ElevatedGrant, &content, mac.trim(), &key)
        .then(|| serde_json::from_str(&content).ok())
        .flatten()
}

fn ttl_seconds(config: &Value) -> u64 {
    config
        .get("configTtlHours")
        .and_then(Value::as_u64)
        .map_or(DEFAULT_TTL_HOURS, |hours| hours.clamp(1, MAX_TTL_HOURS))
        .saturating_mul(SECONDS_PER_HOUR)
}

pub(crate) fn verify_record(
    record: &GrantRecord,
    live_thumbprint: Option<&str>,
    anchor: Option<&TrustAnchor>,
    current: Option<&ElevatedExecution>,
    now_seconds: u64,
) -> GrantCheck {
    if live_thumbprint != Some(record.device_key_thumbprint.as_str()) {
        return GrantCheck::Invalid;
    }
    let Ok(body) = serde_json::from_str::<Value>(&record.body) else {
        return GrantCheck::Invalid;
    };
    let (typ, config) = match record.typ {
        RetainedTyp::Config => (Typ::Config, Some(&body)),
        RetainedTyp::Bootstrap => (Typ::Bootstrap, body.get("config")),
    };
    let Some(config) = config else {
        return GrantCheck::Invalid;
    };
    let input = VerifyInput {
        header: Some(&record.header),
        raw_body: &record.body,
        typ,
        anchor,
        first_use_key: None,
        expected_nonce: record.nonce.as_deref(),
        expected_user_id: Some(&record.subject),
        expected_deployment: None,
        now_seconds,
    };
    let Ok(verified) = verify_retained(&input, ttl_seconds(config)) else {
        return GrantCheck::Invalid;
    };
    let Some(retained) = config
        .get(super::MANAGED_KEY)
        .and_then(|section| serde_json::from_value::<ElevatedExecution>(section.clone()).ok())
    else {
        return GrantCheck::Invalid;
    };
    if !retained.grants()
        || !retained.bound_to(&verified.envelope.user_id, &record.device_key_thumbprint)
        || current != Some(&retained)
    {
        return GrantCheck::Invalid;
    }
    GrantCheck::Verified(retained)
}

pub(crate) fn check(current: Option<&ElevatedExecution>) -> GrantCheck {
    let Some(dir) = crate::enrollment::console::provisioned_dir() else {
        return GrantCheck::Missing;
    };
    let Some(record) = read_record(&dir) else {
        return GrantCheck::Missing;
    };
    let console = crate::enrollment::console::resolve_admin_console()
        .ok()
        .flatten();
    let anchor = console
        .as_ref()
        .and_then(crate::config_trust::stored_anchor);
    if anchor.is_none() {
        return GrantCheck::Invalid;
    }
    let live = console
        .as_ref()
        .and_then(crate::enrollment::managed::live_key_thumbprint);
    verify_record(
        &record,
        live.as_deref(),
        anchor.as_ref(),
        current,
        crate::provision::verify::now_seconds(),
    )
}

#[cfg(test)]
#[path = "elevated_execution_grant_tests.rs"]
mod tests;
