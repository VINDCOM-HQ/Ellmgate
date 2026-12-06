use rusqlite::{OptionalExtension, params};

use crate::error::{StoreError, StoreResult};
use crate::sessions::session_exists;
use crate::store::{Store, random_token};

pub const LEASE_TTL_MS: i64 = 30_000;
pub const LEASE_RENEW_MS: i64 = 10_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseHolder(String);

impl LeaseHolder {
    pub fn generate() -> StoreResult<Self> {
        random_token(16).map(Self)
    }

    pub fn from_token(token: &str) -> StoreResult<Self> {
        let valid =
            (8..=64).contains(&token.len()) && token.bytes().all(|byte| byte.is_ascii_hexdigit());
        if valid {
            Ok(Self(token.to_ascii_lowercase()))
        } else {
            Err(StoreError::InvalidInput(
                "lease holders are 8 to 64 hex characters",
            ))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnLease {
    pub session_id: String,
    pub holder: LeaseHolder,
    pub expires_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseState {
    Held { cancel_requested: bool },
    Lost,
}

fn expiry(now_ms: i64, ttl_ms: i64) -> StoreResult<i64> {
    if ttl_ms <= 0 {
        return Err(StoreError::InvalidInput("lease lifetime must be positive"));
    }
    now_ms
        .checked_add(ttl_ms)
        .ok_or(StoreError::InvalidInput("lease expiry overflow"))
}

impl Store {
    pub fn acquire_turn_lease(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        holder: &LeaseHolder,
        now_ms: i64,
        ttl_ms: i64,
    ) -> StoreResult<TurnLease> {
        let expires_ms = expiry(now_ms, ttl_ms)?;
        self.write(|ctx| {
            if !session_exists(ctx, workspace_id, session_id)? {
                return Err(StoreError::NotFound);
            }
            let current: Option<(String, i64)> = ctx.sql(
                ctx.conn
                    .query_row(
                        "SELECT holder, expires_ms FROM session_lease WHERE session_id = ?1",
                        params![session_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional(),
            )?;
            if let Some((current_holder, current_expiry)) = current
                && current_holder != holder.as_str()
                && current_expiry > now_ms
            {
                return Err(StoreError::SessionBusy);
            }
            ctx.sql(ctx.conn.execute(
                "INSERT INTO session_lease (session_id, holder, expires_ms, cancel_requested) VALUES (?1, ?2, ?3, 0) ON CONFLICT(session_id) DO UPDATE SET holder = excluded.holder, expires_ms = excluded.expires_ms, cancel_requested = 0",
                params![session_id, holder.as_str(), expires_ms],
            ))?;
            Ok(TurnLease {
                session_id: session_id.to_owned(),
                holder: holder.clone(),
                expires_ms,
            })
        })
    }

    pub fn renew_turn_lease(
        &mut self,
        session_id: &str,
        holder: &LeaseHolder,
        now_ms: i64,
        ttl_ms: i64,
    ) -> StoreResult<LeaseState> {
        let expires_ms = expiry(now_ms, ttl_ms)?;
        self.write(|ctx| {
            let changed = ctx.sql(ctx.conn.execute(
                "UPDATE session_lease SET expires_ms = ?1 WHERE session_id = ?2 AND holder = ?3",
                params![expires_ms, session_id, holder.as_str()],
            ))?;
            if changed != 1 {
                return Ok(LeaseState::Lost);
            }
            let cancel: i64 = ctx.sql(ctx.conn.query_row(
                "SELECT cancel_requested FROM session_lease WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            ))?;
            Ok(LeaseState::Held {
                cancel_requested: cancel == 1,
            })
        })
    }

    pub fn turn_lease_state(
        &self,
        session_id: &str,
        holder: &LeaseHolder,
    ) -> StoreResult<LeaseState> {
        self.read(|ctx| {
            let cancel: Option<i64> = ctx.sql(
                ctx.conn
                    .query_row(
                        "SELECT cancel_requested FROM session_lease WHERE session_id = ?1 AND holder = ?2",
                        params![session_id, holder.as_str()],
                        |row| row.get(0),
                    )
                    .optional(),
            )?;
            Ok(match cancel {
                Some(flag) => LeaseState::Held {
                    cancel_requested: flag == 1,
                },
                None => LeaseState::Lost,
            })
        })
    }

    pub fn release_turn_lease(
        &mut self,
        session_id: &str,
        holder: &LeaseHolder,
    ) -> StoreResult<bool> {
        self.write(|ctx| {
            let changed = ctx.sql(ctx.conn.execute(
                "DELETE FROM session_lease WHERE session_id = ?1 AND holder = ?2",
                params![session_id, holder.as_str()],
            ))?;
            Ok(changed == 1)
        })
    }

    pub fn request_turn_cancel(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        now_ms: i64,
    ) -> StoreResult<bool> {
        self.write(|ctx| {
            let changed = ctx.sql(ctx.conn.execute(
                "UPDATE session_lease SET cancel_requested = 1 WHERE session_id = ?1 AND expires_ms > ?2 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?3)",
                params![session_id, now_ms, workspace_id],
            ))?;
            Ok(changed == 1)
        })
    }

    pub fn live_turn_leases(&self, now_ms: i64) -> StoreResult<Vec<String>> {
        self.read(|ctx| {
            let mut statement = ctx.sql(ctx.conn.prepare(
                "SELECT session_id FROM session_lease WHERE expires_ms > ?1 ORDER BY session_id",
            ))?;
            let rows = ctx.sql(statement.query_map(params![now_ms], |row| row.get(0)))?;
            rows.map(|value| ctx.sql(value)).collect()
        })
    }

    pub fn turn_lease_is_live(&self, session_id: &str, now_ms: i64) -> StoreResult<bool> {
        self.read(|ctx| {
            ctx.sql(
                ctx.conn
                    .query_row(
                        "SELECT 1 FROM session_lease WHERE session_id = ?1 AND expires_ms > ?2",
                        params![session_id, now_ms],
                        |_| Ok(()),
                    )
                    .optional(),
            )
            .map(|found| found.is_some())
        })
    }
}
