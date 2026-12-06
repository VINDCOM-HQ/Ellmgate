use serde::{Deserialize, Deserializer};

use crate::wire_format::{canonical_b64url, nullable, rfc3339_seconds, uuid};

const MAX_DEVICE_IDS: usize = 64;
pub const MAX_FEED_PAGE: usize = 1000;
const MAX_CURSOR_LEN: usize = 256;
const MAX_POLL_INTERVAL_SECONDS: u64 = 60;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub type KeyThumbprint = [u8; 32];

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
enum WireEntry {
    #[serde(rename = "enrollment", rename_all = "camelCase")]
    Enrollment {
        enrollment_id: String,
        device_key_thumbprint: String,
        #[serde(deserialize_with = "nullable")]
        mak_thumbprint: Option<String>,
        device_ids: Vec<String>,
        revoked_at: String,
    },
    #[serde(rename = "user_key", rename_all = "camelCase")]
    UserKey {
        enrollment_id: String,
        user_key_id: String,
        user_key_thumbprint: String,
        revoked_at: String,
    },
    #[serde(rename = "bot_host", rename_all = "camelCase")]
    BotHost {
        bot_host_id: String,
        revoked_at: String,
    },
    #[serde(rename = "bot_replica", rename_all = "camelCase")]
    BotReplica {
        bot_host_id: String,
        replica_id: String,
        key_thumbprint: String,
        revoked_at: String,
    },
    #[serde(rename = "bot_epoch", rename_all = "camelCase")]
    BotEpoch {
        bot_host_id: String,
        epoch: u64,
        revoked_at: String,
    },
    #[serde(rename = "user_offboarded", rename_all = "camelCase")]
    UserOffboarded { user_id: String, revoked_at: String },
    #[serde(rename = "user_credentials", rename_all = "camelCase")]
    UserCredentials {
        user_id: String,
        credential_version: u64,
        #[serde(deserialize_with = "nullable")]
        tokens_valid_after: Option<String>,
        revoked_at: String,
    },
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum FeedPosition {
    Start {},
    Cursor { value: String },
    Since { value: String },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireFeed {
    v: u8,
    revocations: Vec<WireEntry>,
    #[serde(deserialize_with = "nullable")]
    next_cursor: Option<String>,
    poll_interval_seconds: u64,
    #[serde(default, deserialize_with = "present")]
    position: Option<FeedPosition>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevokedEntry {
    Enrollment {
        enrollment_id: uuid::Uuid,
        device_key_thumbprint: KeyThumbprint,
        mak_thumbprint: Option<KeyThumbprint>,
        revoked_at: i64,
    },
    UserKey {
        enrollment_id: uuid::Uuid,
        user_key_thumbprint: KeyThumbprint,
        revoked_at: i64,
    },
    BotHost {
        bot_host_id: uuid::Uuid,
        revoked_at: i64,
    },
    BotKey {
        bot_host_id: uuid::Uuid,
        key_thumbprint: KeyThumbprint,
        revoked_at: i64,
    },
    BotEpoch {
        bot_host_id: uuid::Uuid,
        epoch: u64,
        revoked_at: i64,
    },
    UserOffboarded {
        user_id: uuid::Uuid,
        revoked_at: i64,
    },
    UserCredentials {
        user_id: uuid::Uuid,
        credential_version: u64,
        tokens_valid_after: Option<i64>,
        revoked_at: i64,
    },
}

#[cfg(test)]
pub(crate) fn test_thumbprint(value: &str) -> KeyThumbprint {
    use sha2::Digest;
    canonical_b64url::<32>(value).unwrap_or_else(|| sha2::Sha256::digest(value.as_bytes()).into())
}

#[cfg(test)]
pub(crate) fn test_uuid(value: &str) -> uuid::Uuid {
    uuid(value).unwrap_or_else(|| {
        let digest = test_thumbprint(value);
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        uuid::Uuid::from_bytes(bytes)
    })
}

impl RevokedEntry {
    #[must_use]
    pub fn revoked_at(&self) -> i64 {
        match self {
            Self::Enrollment { revoked_at, .. }
            | Self::UserKey { revoked_at, .. }
            | Self::BotHost { revoked_at, .. }
            | Self::BotKey { revoked_at, .. }
            | Self::BotEpoch { revoked_at, .. }
            | Self::UserOffboarded { revoked_at, .. }
            | Self::UserCredentials { revoked_at, .. } => *revoked_at,
        }
    }

    #[cfg(test)]
    pub(crate) fn enrollment(
        enrollment_id: &str,
        device_key_thumbprint: &str,
        revoked_at: u64,
    ) -> Self {
        Self::Enrollment {
            enrollment_id: test_uuid(enrollment_id),
            device_key_thumbprint: test_thumbprint(device_key_thumbprint),
            mak_thumbprint: None,
            revoked_at: i64::try_from(revoked_at).unwrap_or(i64::MAX),
        }
    }

    #[cfg(test)]
    pub(crate) fn user_key(
        enrollment_id: &str,
        user_key_thumbprint: &str,
        revoked_at: u64,
    ) -> Self {
        Self::UserKey {
            enrollment_id: test_uuid(enrollment_id),
            user_key_thumbprint: test_thumbprint(user_key_thumbprint),
            revoked_at: i64::try_from(revoked_at).unwrap_or(i64::MAX),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedPage {
    pub entries: Vec<RevokedEntry>,
    pub next_cursor: Option<String>,
    pub poll_interval_seconds: u64,
    pub position: Option<FeedPosition>,
}

fn thumbprint(value: &str) -> Option<KeyThumbprint> {
    canonical_b64url::<32>(value)
}

fn cursor(value: &str) -> bool {
    (1..=MAX_CURSOR_LEN).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn entry(wire: WireEntry) -> Option<RevokedEntry> {
    match wire {
        WireEntry::Enrollment {
            enrollment_id,
            device_key_thumbprint,
            mak_thumbprint,
            device_ids,
            revoked_at,
        } => {
            let ids_valid = device_ids.len() <= MAX_DEVICE_IDS
                && device_ids.iter().all(|id| uuid(id).is_some());
            ids_valid.then_some(())?;
            let mak_thumbprint = match mak_thumbprint.as_deref() {
                Some(value) => Some(thumbprint(value)?),
                None => None,
            };
            Some(RevokedEntry::Enrollment {
                revoked_at: rfc3339_seconds(&revoked_at)?,
                enrollment_id: uuid(&enrollment_id)?,
                device_key_thumbprint: thumbprint(&device_key_thumbprint)?,
                mak_thumbprint,
            })
        }
        WireEntry::UserKey {
            enrollment_id,
            user_key_id,
            user_key_thumbprint,
            revoked_at,
        } => {
            uuid(&user_key_id)?;
            Some(RevokedEntry::UserKey {
                revoked_at: rfc3339_seconds(&revoked_at)?,
                enrollment_id: uuid(&enrollment_id)?,
                user_key_thumbprint: thumbprint(&user_key_thumbprint)?,
            })
        }
        WireEntry::BotHost {
            bot_host_id,
            revoked_at,
        } => Some(RevokedEntry::BotHost {
            revoked_at: rfc3339_seconds(&revoked_at)?,
            bot_host_id: uuid(&bot_host_id)?,
        }),
        WireEntry::BotReplica {
            bot_host_id,
            replica_id,
            key_thumbprint,
            revoked_at,
        } => {
            uuid(&replica_id)?;
            Some(RevokedEntry::BotKey {
                revoked_at: rfc3339_seconds(&revoked_at)?,
                bot_host_id: uuid(&bot_host_id)?,
                key_thumbprint: thumbprint(&key_thumbprint)?,
            })
        }
        WireEntry::BotEpoch {
            bot_host_id,
            epoch,
            revoked_at,
        } => (epoch > 0 && epoch <= MAX_SAFE_INTEGER)
            .then_some(())
            .and_then(|()| {
                Some(RevokedEntry::BotEpoch {
                    revoked_at: rfc3339_seconds(&revoked_at)?,
                    bot_host_id: uuid(&bot_host_id)?,
                    epoch,
                })
            }),
        WireEntry::UserOffboarded {
            user_id,
            revoked_at,
        } => Some(RevokedEntry::UserOffboarded {
            revoked_at: rfc3339_seconds(&revoked_at)?,
            user_id: uuid(&user_id)?,
        }),
        WireEntry::UserCredentials {
            user_id,
            credential_version,
            tokens_valid_after,
            revoked_at,
        } => credential_change(user_id, credential_version, tokens_valid_after, revoked_at),
    }
}

fn whole_second_utc(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    let shaped = bytes.len() == 20
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        });
    shaped.then(|| rfc3339_seconds(value)).flatten()
}

fn credential_change(
    user_id: String,
    credential_version: u64,
    tokens_valid_after: Option<String>,
    revoked_at: String,
) -> Option<RevokedEntry> {
    (1..=MAX_SAFE_INTEGER)
        .contains(&credential_version)
        .then_some(())?;
    let tokens_valid_after = match tokens_valid_after.as_deref() {
        Some(value) => Some(whole_second_utc(value)?),
        None => None,
    };
    Some(RevokedEntry::UserCredentials {
        user_id: uuid(&user_id)?,
        credential_version,
        tokens_valid_after,
        revoked_at: rfc3339_seconds(&revoked_at)?,
    })
}

#[must_use]
pub fn parse_feed(raw: &[u8]) -> Option<FeedPage> {
    let wire: WireFeed = serde_json::from_slice(raw).ok()?;
    let valid = wire.v == 2
        && wire.revocations.len() <= MAX_FEED_PAGE
        && wire.next_cursor.as_deref().is_none_or(cursor)
        && (1..=MAX_POLL_INTERVAL_SECONDS).contains(&wire.poll_interval_seconds);
    valid.then_some(())?;
    let entries = wire
        .revocations
        .into_iter()
        .map(entry)
        .collect::<Option<Vec<_>>>()?;
    Some(FeedPage {
        entries,
        next_cursor: wire.next_cursor,
        poll_interval_seconds: wire.poll_interval_seconds,
        position: wire.position,
    })
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
