use std::fmt;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::crypto::{RootKek, Sealed, open, seal};
use crate::ids::{TenantId, UserId};

const SESSION_AAD: &[u8] = b"ibgw/mcp-oauth/broker-session/v1";
const SESSION_VERSION: &str = "v1";
const SESSION_TTL_SECONDS: i64 = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum BrokerSessionError {
    #[error("broker session missing or unreadable")]
    Unreadable,
    #[error("broker session expired")]
    Expired,
    #[error("broker session could not be issued")]
    NotIssued,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct BrokerSession {
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub authorization_id: Uuid,
    pub expires_at: DateTime<Utc>,
}

impl fmt::Debug for BrokerSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BrokerSession")
            .field("tenant_id", &self.tenant_id)
            .field("user_id", &self.user_id)
            .field("authorization_id", &self.authorization_id)
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

#[derive(Serialize, Deserialize)]
struct SessionPayload {
    t: Uuid,
    u: Uuid,
    a: Uuid,
    x: i64,
}

#[derive(Clone)]
pub struct BrokerSessionCodec {
    kek: Arc<RootKek>,
}

impl BrokerSessionCodec {
    #[must_use]
    pub fn new(kek: Arc<RootKek>) -> Self {
        Self { kek }
    }

    pub fn issue(
        &self,
        tenant: TenantId,
        user: UserId,
        authorization_id: Uuid,
    ) -> Result<String, BrokerSessionError> {
        let expires_at = Utc::now() + Duration::seconds(SESSION_TTL_SECONDS);
        let payload = SessionPayload {
            t: tenant.as_uuid(),
            u: user.as_uuid(),
            a: authorization_id,
            x: expires_at.timestamp(),
        };
        let plaintext = serde_json::to_vec(&payload).map_err(|_| BrokerSessionError::NotIssued)?;
        let sealed = seal(&self.kek, tenant, user, SESSION_AAD, &plaintext)
            .map_err(|_| BrokerSessionError::NotIssued)?;

        Ok(format!(
            "{SESSION_VERSION}.{}.{}.{}.{}",
            URL_SAFE_NO_PAD.encode(tenant.as_uuid().as_bytes()),
            URL_SAFE_NO_PAD.encode(user.as_uuid().as_bytes()),
            URL_SAFE_NO_PAD.encode(sealed.nonce),
            URL_SAFE_NO_PAD.encode(&sealed.ciphertext),
        ))
    }

    pub fn open(&self, cookie: &str) -> Result<BrokerSession, BrokerSessionError> {
        let mut parts = cookie.split('.');
        let version = parts.next().ok_or(BrokerSessionError::Unreadable)?;
        if version != SESSION_VERSION {
            return Err(BrokerSessionError::Unreadable);
        }
        let tenant_raw = decode_part(parts.next())?;
        let user_raw = decode_part(parts.next())?;
        let nonce_raw = decode_part(parts.next())?;
        let ciphertext = decode_part(parts.next())?;
        if parts.next().is_some() {
            return Err(BrokerSessionError::Unreadable);
        }

        let tenant = TenantId::new(uuid_from_slice(&tenant_raw)?);
        let user = UserId::new(uuid_from_slice(&user_raw)?);
        let nonce: [u8; 12] = nonce_raw
            .try_into()
            .map_err(|_| BrokerSessionError::Unreadable)?;

        let plaintext = open(
            &self.kek,
            tenant,
            user,
            SESSION_AAD,
            &Sealed { ciphertext, nonce },
        )
        .map_err(|_| BrokerSessionError::Unreadable)?;

        let payload: SessionPayload =
            serde_json::from_slice(&plaintext).map_err(|_| BrokerSessionError::Unreadable)?;

        if payload.t != tenant.as_uuid() || payload.u != user.as_uuid() {
            return Err(BrokerSessionError::Unreadable);
        }

        let expires_at =
            DateTime::from_timestamp(payload.x, 0).ok_or(BrokerSessionError::Unreadable)?;
        if expires_at <= Utc::now() {
            return Err(BrokerSessionError::Expired);
        }

        Ok(BrokerSession {
            tenant_id: TenantId::new(payload.t),
            user_id: UserId::new(payload.u),
            authorization_id: payload.a,
            expires_at,
        })
    }
}

fn decode_part(part: Option<&str>) -> Result<Vec<u8>, BrokerSessionError> {
    URL_SAFE_NO_PAD
        .decode(part.ok_or(BrokerSessionError::Unreadable)?)
        .map_err(|_| BrokerSessionError::Unreadable)
}

fn uuid_from_slice(raw: &[u8]) -> Result<Uuid, BrokerSessionError> {
    Uuid::from_slice(raw).map_err(|_| BrokerSessionError::Unreadable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use secrecy::SecretString;

    fn codec() -> BrokerSessionCodec {
        BrokerSessionCodec::new(Arc::new(
            RootKek::from_secret(&SecretString::from(
                "unit-test-root-kek-material-0123456789abcdef".to_string(),
            ))
            .unwrap(),
        ))
    }

    #[test]
    fn round_trips_the_principal_and_transaction() {
        let codec = codec();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let authorization_id = Uuid::new_v4();
        let cookie = codec.issue(tenant, user, authorization_id).unwrap();
        let session = codec.open(&cookie).unwrap();
        assert_eq!(session.tenant_id, tenant);
        assert_eq!(session.user_id, user);
        assert_eq!(session.authorization_id, authorization_id);
    }

    #[test]
    fn rewriting_the_clear_principal_prefix_is_refused() {
        let codec = codec();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let cookie = codec.issue(tenant, user, Uuid::new_v4()).unwrap();

        let other = UserId::new(Uuid::new_v4());
        let mut parts: Vec<&str> = cookie.split('.').collect();
        let swapped = URL_SAFE_NO_PAD.encode(other.as_uuid().as_bytes());
        parts[2] = &swapped;
        assert_eq!(
            codec.open(&parts.join(".")),
            Err(BrokerSessionError::Unreadable)
        );
    }

    #[test]
    fn a_cookie_from_another_deployment_key_is_refused() {
        let issued = codec()
            .issue(
                TenantId::new(Uuid::new_v4()),
                UserId::new(Uuid::new_v4()),
                Uuid::new_v4(),
            )
            .unwrap();
        let other = BrokerSessionCodec::new(Arc::new(
            RootKek::from_secret(&SecretString::from(
                "a-completely-different-root-kek-0123456789abcd".to_string(),
            ))
            .unwrap(),
        ));
        assert_eq!(other.open(&issued), Err(BrokerSessionError::Unreadable));
    }

    #[test]
    fn a_malformed_cookie_is_refused() {
        let codec = codec();
        for candidate in ["", "v1", "v2.a.b.c.d", "v1.!!!.b.c.d", "v1.a.b.c.d.e"] {
            assert!(
                codec.open(candidate).is_err(),
                "{candidate} must be refused"
            );
        }
    }
}
