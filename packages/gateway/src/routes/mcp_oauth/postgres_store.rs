use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use secrecy::{ExposeSecret, SecretString};
use sqlx::{Postgres, Transaction};
use subtle::ConstantTimeEq;
use tracing::warn;
use uuid::Uuid;

use crate::crypto::RootKek;
use crate::db::Db;
use crate::ids::{TenantId, UserId};

use super::transaction::{
    AuthorizationTransaction, MAX_LIVE_TRANSACTIONS, RestoredTransaction, StoreError,
    TransactionStatus, TransactionStore, digest,
};
use super::transaction_sealing::{
    ProtocolBinding, SLOT_CLIENT_SECRET, SLOT_STATE, SLOT_VERIFIER, open_slot, seal_slot,
};

pub const BROKER_SCOPE_SETTING: &str = "app.mcp_oauth_broker";
pub const BROKER_SCOPE_VALUE: &str = "on";

const DIGEST_LEN: usize = 32;
const RETURNED_COLUMNS: &str = "id, tenant_id, user_id, status, server_name, mcp_server_id, \
     resource, issuer, client_id, token_endpoint_auth_method, authorization_endpoint, \
     token_endpoint, redirect_uri, scopes, issuer_parameter_supported, launch_token_digest, \
     state_ct, state_nonce, code_verifier_ct, code_verifier_nonce, client_secret_ct, \
     client_secret_nonce, created_at, expires_at";

pub struct PostgresTransactionStore {
    db: Db,
    kek: Arc<RootKek>,
    capacity: usize,
}

impl PostgresTransactionStore {
    #[must_use]
    pub fn new(db: Db, kek: Arc<RootKek>) -> Self {
        Self {
            db,
            kek,
            capacity: MAX_LIVE_TRANSACTIONS,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn with_capacity(db: Db, kek: Arc<RootKek>, capacity: usize) -> Self {
        Self { db, kek, capacity }
    }

    async fn scope(&self) -> Result<Transaction<'_, Postgres>, StoreError> {
        let mut tx = self.db.pool().begin().await.map_err(store_unavailable)?;
        sqlx::query("SELECT set_config($1, $2, true)")
            .bind(BROKER_SCOPE_SETTING)
            .bind(BROKER_SCOPE_VALUE)
            .execute(&mut *tx)
            .await
            .map_err(store_unavailable)?;
        Ok(tx)
    }

    async fn claim(&self, sql: &str, id: Option<Uuid>, key: &[u8]) -> ClaimOutcome {
        let mut tx = match self.scope().await {
            Ok(tx) => tx,
            Err(error) => return ClaimOutcome::Refused(error),
        };
        let mut query = sqlx::query_as::<_, TransactionRow>(sql);
        if let Some(id) = id {
            query = query.bind(id);
        }
        query = query.bind(key);
        let row = match query.fetch_optional(&mut *tx).await {
            Ok(row) => row,
            Err(error) => {
                warn!(error = %error, "mcp oauth transaction claim failed");
                return ClaimOutcome::Refused(StoreError::Unavailable);
            }
        };
        let Some(row) = row else {
            let _ = tx.commit().await;
            return ClaimOutcome::NoSuchTransaction;
        };
        match self.hydrate(row) {
            Ok(transaction) => match tx.commit().await {
                Ok(()) => ClaimOutcome::Claimed(Box::new(transaction)),
                Err(error) => {
                    warn!(error = %error, "mcp oauth transaction claim could not commit");
                    ClaimOutcome::Refused(StoreError::Unavailable)
                }
            },
            Err(error) => ClaimOutcome::Refused(error),
        }
    }

    fn hydrate(&self, row: TransactionRow) -> Result<AuthorizationTransaction, StoreError> {
        let tenant_id = TenantId::new(row.tenant_id);
        let user_id = UserId::new(row.user_id);
        let status = TransactionStatus::from_wire(&row.status).ok_or_else(|| {
            warn!("mcp oauth transaction row carries an unrecognised status");
            StoreError::Unavailable
        })?;
        let binding = ProtocolBinding {
            tenant: tenant_id,
            user: user_id,
            authorization_id: row.id,
            server_name: row.server_name.clone(),
            mcp_server_id: row.mcp_server_id.clone(),
            resource: row.resource.clone(),
            issuer: row.issuer.clone(),
            client_id: row.client_id.clone(),
            token_endpoint_auth_method: row.token_endpoint_auth_method.clone(),
            authorization_endpoint: row.authorization_endpoint.clone(),
            token_endpoint: row.token_endpoint.clone(),
            redirect_uri: row.redirect_uri.clone(),
            scopes: row.scopes.clone(),
            issuer_parameter_supported: row.issuer_parameter_supported,
        };

        let state = open_slot(
            &self.kek,
            &binding,
            SLOT_STATE,
            row.state_ct,
            row.state_nonce,
        )?;
        let code_verifier = open_slot(
            &self.kek,
            &binding,
            SLOT_VERIFIER,
            row.code_verifier_ct,
            row.code_verifier_nonce,
        )?;
        let client_secret = match (row.client_secret_ct, row.client_secret_nonce) {
            (Some(ciphertext), Some(nonce)) => Some(SecretString::from(open_slot(
                &self.kek,
                &binding,
                SLOT_CLIENT_SECRET,
                Some(ciphertext),
                Some(nonce),
            )?)),
            _ => None,
        };

        let launch_token_digest: [u8; DIGEST_LEN] =
            row.launch_token_digest.try_into().map_err(|_| {
                warn!("mcp oauth transaction row carries a malformed launch digest");
                StoreError::Unavailable
            })?;

        Ok(AuthorizationTransaction::restore(RestoredTransaction {
            id: row.id,
            tenant_id,
            user_id,
            server_name: binding.server_name,
            mcp_server_id: binding.mcp_server_id,
            resource: binding.resource,
            issuer: binding.issuer,
            client_id: binding.client_id,
            client_secret,
            token_endpoint_auth_method: binding.token_endpoint_auth_method,
            authorization_endpoint: binding.authorization_endpoint,
            token_endpoint: binding.token_endpoint,
            redirect_uri: binding.redirect_uri,
            scopes: binding.scopes,
            issuer_parameter_supported: binding.issuer_parameter_supported,
            status,
            created_at: row.created_at,
            expires_at: row.expires_at,
            state,
            code_verifier,
            launch_token_digest,
        }))
    }
}

enum ClaimOutcome {
    Claimed(Box<AuthorizationTransaction>),
    NoSuchTransaction,
    Refused(StoreError),
}

fn store_unavailable(error: sqlx::Error) -> StoreError {
    warn!(error = %error, "mcp oauth transaction store is unavailable");
    StoreError::Unavailable
}

#[derive(sqlx::FromRow)]
struct TransactionRow {
    id: Uuid,
    tenant_id: Uuid,
    user_id: Uuid,
    status: String,
    server_name: String,
    mcp_server_id: Option<String>,
    resource: String,
    issuer: String,
    client_id: String,
    token_endpoint_auth_method: String,
    authorization_endpoint: String,
    token_endpoint: String,
    redirect_uri: String,
    scopes: Vec<String>,
    issuer_parameter_supported: bool,
    launch_token_digest: Vec<u8>,
    state_ct: Option<Vec<u8>>,
    state_nonce: Option<Vec<u8>>,
    code_verifier_ct: Option<Vec<u8>>,
    code_verifier_nonce: Option<Vec<u8>>,
    client_secret_ct: Option<Vec<u8>>,
    client_secret_nonce: Option<Vec<u8>>,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

fn insert_sql() -> String {
    format!(
        "WITH reclaimed AS (\
             DELETE FROM mcp_oauth_transactions WHERE expires_at <= now()\
         ), live AS (\
             SELECT count(*) AS n FROM mcp_oauth_transactions WHERE expires_at > now()\
         ) \
         INSERT INTO mcp_oauth_transactions ({INSERT_COLUMNS}) \
         SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::text, $8::text, \
                $9::text, $10::text, $11::text, $12::text, $13::text, $14::text[], $15::boolean, \
                $16::bytea, $17::bytea, $18::bytea, $19::bytea, $20::bytea, $21::bytea, \
                $22::bytea, $23::bytea, $24::timestamptz, $25::timestamptz \
           FROM live WHERE live.n < $26::bigint"
    )
}

const INSERT_COLUMNS: &str = "id, tenant_id, user_id, status, server_name, mcp_server_id, \
     resource, issuer, client_id, token_endpoint_auth_method, authorization_endpoint, \
     token_endpoint, redirect_uri, scopes, issuer_parameter_supported, launch_token_digest, \
     state_digest, state_ct, state_nonce, code_verifier_ct, code_verifier_nonce, \
     client_secret_ct, client_secret_nonce, created_at, expires_at";

fn consume_launch_sql() -> String {
    format!(
        "UPDATE mcp_oauth_transactions SET status = 'launched' \
         WHERE id = $1 AND status = 'initiated' AND expires_at > now() \
           AND launch_token_digest = $2 \
         RETURNING {RETURNED_COLUMNS}"
    )
}

fn consume_state_sql() -> String {
    format!(
        "UPDATE mcp_oauth_transactions SET state_digest = NULL \
         WHERE state_digest = $1 AND expires_at > now() \
         RETURNING {RETURNED_COLUMNS}"
    )
}

const FINISH_SQL: &str = "UPDATE mcp_oauth_transactions SET status = $2::text, \
         state_digest = NULL, state_ct = NULL, state_nonce = NULL, \
         code_verifier_ct = NULL, code_verifier_nonce = NULL, \
         client_secret_ct = NULL, client_secret_nonce = NULL \
     WHERE id = $1 AND status NOT IN ('completed', 'failed')";

const STATUS_SQL: &str = "SELECT status FROM mcp_oauth_transactions \
     WHERE id = $1 AND tenant_id = $2 AND user_id = $3";

#[async_trait]
impl TransactionStore for PostgresTransactionStore {
    async fn insert(&self, transaction: AuthorizationTransaction) -> Result<(), StoreError> {
        let binding = ProtocolBinding::of(&transaction);
        let state = seal_slot(&self.kek, &binding, SLOT_STATE, transaction.state())?;
        let verifier = seal_slot(
            &self.kek,
            &binding,
            SLOT_VERIFIER,
            transaction.code_verifier(),
        )?;
        let client_secret = match transaction.client_secret.as_ref() {
            Some(secret) => Some(seal_slot(
                &self.kek,
                &binding,
                SLOT_CLIENT_SECRET,
                secret.expose_secret(),
            )?),
            None => None,
        };

        let capacity = i64::try_from(self.capacity).unwrap_or(i64::MAX);
        let state_digest = digest(transaction.state());
        let launch_digest = *transaction.launch_token_digest();
        let sql = insert_sql();
        let mut tx = self.scope().await?;
        let written = sqlx::query(&sql)
            .bind(transaction.id)
            .bind(transaction.tenant_id.as_uuid())
            .bind(transaction.user_id.as_uuid())
            .bind(transaction.status.as_wire())
            .bind(&transaction.server_name)
            .bind(transaction.mcp_server_id.as_deref())
            .bind(&transaction.resource)
            .bind(&transaction.issuer)
            .bind(&transaction.client_id)
            .bind(&transaction.token_endpoint_auth_method)
            .bind(&transaction.authorization_endpoint)
            .bind(&transaction.token_endpoint)
            .bind(&transaction.redirect_uri)
            .bind(&transaction.scopes[..])
            .bind(transaction.issuer_parameter_supported)
            .bind(&launch_digest[..])
            .bind(&state_digest[..])
            .bind(&state.ciphertext)
            .bind(&state.nonce[..])
            .bind(&verifier.ciphertext)
            .bind(&verifier.nonce[..])
            .bind(client_secret.as_ref().map(|s| s.ciphertext.clone()))
            .bind(client_secret.as_ref().map(|s| s.nonce.to_vec()))
            .bind(transaction.created_at)
            .bind(transaction.expires_at)
            .bind(capacity)
            .execute(&mut *tx)
            .await
            .map_err(store_unavailable)?;

        let admitted = written.rows_affected() == 1;
        tx.commit().await.map_err(store_unavailable)?;
        if admitted {
            Ok(())
        } else {
            Err(StoreError::AtCapacity)
        }
    }

    async fn consume_launch(
        &self,
        authorization_id: Uuid,
        launch_token: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError> {
        let presented = digest(launch_token);
        let sql = consume_launch_sql();
        match self.claim(&sql, Some(authorization_id), &presented).await {
            ClaimOutcome::Claimed(transaction) => {
                if presented
                    .ct_eq(transaction.launch_token_digest())
                    .unwrap_u8()
                    != 1
                {
                    warn!(
                        event = "mcp_oauth_launch_digest_disagreement",
                        "the claimed transaction does not carry the presented capability"
                    );
                    return Err(StoreError::Unavailable);
                }
                Ok(Some(*transaction))
            }
            ClaimOutcome::NoSuchTransaction => Ok(None),
            ClaimOutcome::Refused(error) => Err(error),
        }
    }

    async fn consume_state(
        &self,
        state: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError> {
        let sql = consume_state_sql();
        let presented = digest(state);
        match self.claim(&sql, None, &presented).await {
            ClaimOutcome::Claimed(transaction) => Ok(Some(*transaction)),
            ClaimOutcome::NoSuchTransaction => Ok(None),
            ClaimOutcome::Refused(error) => Err(error),
        }
    }

    async fn status(
        &self,
        tenant: TenantId,
        user: UserId,
        authorization_id: Uuid,
    ) -> Result<Option<TransactionStatus>, StoreError> {
        let mut tx = self.scope().await?;
        let stored: Option<String> = sqlx::query_scalar(STATUS_SQL)
            .bind(authorization_id)
            .bind(tenant.as_uuid())
            .bind(user.as_uuid())
            .fetch_optional(&mut *tx)
            .await
            .map_err(store_unavailable)?;
        tx.commit().await.map_err(store_unavailable)?;
        Ok(stored.as_deref().and_then(TransactionStatus::from_wire))
    }

    async fn finish(
        &self,
        authorization_id: Uuid,
        status: TransactionStatus,
    ) -> Result<(), StoreError> {
        if !status.is_terminal() {
            return Ok(());
        }
        let mut tx = self.scope().await?;
        sqlx::query(FINISH_SQL)
            .bind(authorization_id)
            .bind(status.as_wire())
            .execute(&mut *tx)
            .await
            .map_err(store_unavailable)?;
        tx.commit().await.map_err(store_unavailable)?;
        Ok(())
    }

    #[cfg(any(test, feature = "testing"))]
    async fn expire_all_for_test(&self) {
        let Ok(mut tx) = self.scope().await else {
            return;
        };
        let _ = sqlx::query(
            "UPDATE mcp_oauth_transactions SET expires_at = now() - interval '1 second'",
        )
        .execute(&mut *tx)
        .await;
        let _ = tx.commit().await;
    }

    #[cfg(any(test, feature = "testing"))]
    async fn debug_snapshot_for_test(
        &self,
        authorization_id: Uuid,
    ) -> Option<AuthorizationTransaction> {
        let mut tx = self.scope().await.ok()?;
        let sql = format!("SELECT {RETURNED_COLUMNS} FROM mcp_oauth_transactions WHERE id = $1");
        let row = sqlx::query_as::<_, TransactionRow>(&sql)
            .bind(authorization_id)
            .fetch_optional(&mut *tx)
            .await
            .ok()
            .flatten()?;
        let _ = tx.commit().await;
        self.hydrate(row).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_transition_is_one_guarded_statement() {
        let launch = consume_launch_sql();
        assert!(launch.starts_with("UPDATE mcp_oauth_transactions"));
        assert!(launch.contains("status = 'initiated'"));
        assert!(launch.contains("expires_at > now()"));
        assert!(launch.contains("launch_token_digest = $2"));
        assert!(launch.contains("RETURNING"));
        assert!(
            !launch.contains("SELECT"),
            "a claim must not read then write"
        );

        let state = consume_state_sql();
        assert!(state.starts_with("UPDATE mcp_oauth_transactions"));
        assert!(state.contains("state_digest = NULL"));
        assert!(state.contains("state_digest = $1"));
        assert!(state.contains("expires_at > now()"));
        assert!(state.contains("RETURNING"));
        assert!(
            !state.contains("SELECT"),
            "a claim must not read then write"
        );

        assert!(FINISH_SQL.starts_with("UPDATE mcp_oauth_transactions"));
        assert!(FINISH_SQL.contains("status NOT IN ('completed', 'failed')"));
        assert!(!FINISH_SQL.contains("SELECT"));
    }

    #[test]
    fn the_insert_statement_reclaims_and_bounds_in_the_same_statement() {
        let sql = insert_sql();
        assert!(sql.contains("DELETE FROM mcp_oauth_transactions WHERE expires_at <= now()"));
        assert!(sql.contains("live.n < $26::bigint"));
        assert_eq!(
            sql.matches("INSERT INTO").count(),
            1,
            "one statement admits the row, reclaims expired rows and enforces the ceiling"
        );
    }
}
