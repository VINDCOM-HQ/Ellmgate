use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection, PgPool, Postgres, Transaction};
use tracing::info;

use crate::auth::AuthedUser;
use crate::error::Result;
use crate::ids::{TenantId, UserId};

pub const MAX_DEVICE_KEYS_PER_USER: usize = 5;

pub(crate) const fn device_keys_to_evict(current: usize, cap: usize) -> usize {
    if cap == 0 {
        return current;
    }
    if current < cap { 0 } else { current + 1 - cap }
}

const PROVISIONING_HINT: &str = "the gateway connects as a dedicated NON-SUPERUSER, NON-BYPASSRLS \
     role (default `gateway`) that must already exist along with its database. \
     Provision it first — see docker/init-databases.sh (it creates the \
     `gateway` role + `ellmgate_gateway` database on first Postgres init) \
     — then check GATEWAY_DATABASE_URL points at that role/database. On an \
     EXISTING pgdata volume the init script does NOT re-run, so create the role \
     and database manually.";

pub async fn ensure_database(url: &str) -> anyhow::Result<()> {
    use anyhow::Context as _;

    let opts =
        crate::transport_policy::postgres_options(url, crate::transport_policy::development())?;
    let db_name = opts
        .get_database()
        .unwrap_or("ellmgate_gateway")
        .to_string();

    let maintenance_opts = opts.clone().database("postgres");
    let mut conn = sqlx::postgres::PgConnection::connect_with(&maintenance_opts)
        .await
        .with_context(|| {
            format!(
                "could not connect to Postgres to check/create database {db_name:?}: \
                 {PROVISIONING_HINT}"
            )
        })?;

    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1)")
            .bind(&db_name)
            .fetch_one(&mut conn)
            .await
            .with_context(|| {
                format!("could not query for database {db_name:?}: {PROVISIONING_HINT}")
            })?;

    if !exists {
        let safe_name = db_name.replace('"', "\"\"");
        sqlx::query(&format!("CREATE DATABASE \"{safe_name}\""))
            .execute(&mut conn)
            .await
            .with_context(|| {
                format!(
                    "database {db_name:?} does not exist and could not be created \
                     (the gateway role is intentionally NOCREATEDB): {PROVISIONING_HINT}"
                )
            })?;
        info!(database = %db_name, "created database");
    }

    conn.close().await?;
    Ok(())
}

#[derive(Clone)]
pub struct Db {
    pool: PgPool,
}

impl Db {
    pub async fn connect(url: &str, max_connections: u32) -> Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .connect_with(crate::transport_policy::postgres_options(
                url,
                crate::transport_policy::development(),
            )?)
            .await?;
        Ok(Self { pool })
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn connect_lazy_for_tests(url: &str) -> Result<Self> {
        let pool = PgPoolOptions::new().max_connections(1).connect_lazy(url)?;
        Ok(Self { pool })
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub async fn assert_rls_enforceable(&self, allow_override: bool) -> anyhow::Result<()> {
        use anyhow::Context as _;
        let (is_super, bypass_rls, role): (bool, bool, String) = sqlx::query_as(
            "SELECT rolsuper, rolbypassrls, rolname FROM pg_roles WHERE rolname = current_user",
        )
        .fetch_one(&self.pool)
        .await
        .context("reading connection role privileges")?;

        if is_super || bypass_rls {
            if allow_override {
                tracing::warn!(
                    role = %role, rolsuper = is_super, rolbypassrls = bypass_rls,
                    "DB role BYPASSES row-level security — isolation is NOT enforced. \
                     Permitted only because GATEWAY_ALLOW_SUPERUSER_DB=true (dev). \
                     NEVER run production this way."
                );
                return Ok(());
            }
            anyhow::bail!(
                "DB role '{role}' bypasses row-level security (rolsuper={is_super}, \
                 rolbypassrls={bypass_rls}); per-user/per-tenant isolation would NOT be \
                 enforced. Connect as a dedicated non-superuser, non-BYPASSRLS role, or set \
                 GATEWAY_ALLOW_SUPERUSER_DB=true to override (dev only)."
            );
        }
        Ok(())
    }

    pub async fn assert_rls_forced(&self, allow_override: bool) -> anyhow::Result<()> {
        use anyhow::Context as _;
        let unforced: Vec<String> = sqlx::query_scalar(
            "SELECT c.relname \
               FROM pg_class c \
               JOIN pg_namespace n ON n.oid = c.relnamespace \
              WHERE n.nspname = 'public' \
                AND c.relkind = 'r' \
                AND c.relrowsecurity = true \
                AND c.relforcerowsecurity = false \
              ORDER BY c.relname",
        )
        .fetch_all(&self.pool)
        .await
        .context("checking FORCE ROW LEVEL SECURITY coverage")?;

        if !unforced.is_empty() {
            if allow_override {
                tracing::warn!(
                    tables = ?unforced,
                    "RLS-enabled tables are not FORCEd — the owner role bypasses their policies. \
                     Permitted only because GATEWAY_ALLOW_SUPERUSER_DB=true (dev). \
                     Add `ALTER TABLE <t> FORCE ROW LEVEL SECURITY`."
                );
                return Ok(());
            }
            anyhow::bail!(
                "tables have RLS ENABLEd but not FORCEd: {}. The gateway owns these tables, so \
                 the owner bypasses their policies and per-tenant/per-user isolation is NOT \
                 enforced. Add `ALTER TABLE <t> FORCE ROW LEVEL SECURITY` (see migration 0010).",
                unforced.join(", ")
            );
        }
        Ok(())
    }

    pub async fn scope<'a>(&'a self, authed: &AuthedUser) -> Result<ScopedDb<'a>> {
        let mut scoped = self.scope_raw(authed.tenant(), authed.user()).await?;
        if let Some(delegation) = authed.delegation() {
            sqlx::query("SELECT set_config('app.bot_host_id', $1, true)")
                .bind(delegation.bot_host_id().to_string())
                .execute(scoped.tx().as_mut())
                .await?;
        }
        Ok(scoped)
    }

    pub async fn bind_device_key(&self, authed: &AuthedUser, jkt: &str) -> Result<()> {
        self.bind_device_key_with_source(authed, jkt, None).await
    }

    pub async fn bind_device_key_with_source(
        &self,
        authed: &AuthedUser,
        jkt: &str,
        source_ip: Option<&str>,
    ) -> Result<()> {
        let mut scoped = self.scope(authed).await?;

        let known: Option<i32> =
            sqlx::query_scalar("SELECT 1 FROM user_device_keys WHERE jkt = $1 LIMIT 1")
                .bind(jkt)
                .fetch_optional(scoped.tx().as_mut())
                .await?;

        if known.is_some() {
            scoped.commit().await?;
            return Ok(());
        }

        let existing: i64 = sqlx::query_scalar("SELECT count(*) FROM user_device_keys")
            .fetch_one(scoped.tx().as_mut())
            .await?;
        let evict = device_keys_to_evict(existing.max(0) as usize, MAX_DEVICE_KEYS_PER_USER);

        if evict > 0 {
            sqlx::query(
                "DELETE FROM user_device_keys \
                   WHERE jkt IN ( \
                       SELECT jkt FROM user_device_keys \
                       ORDER BY created_at ASC, jkt ASC \
                       LIMIT $1 \
                   )",
            )
            .bind(evict as i64)
            .execute(scoped.tx().as_mut())
            .await?;
        }

        sqlx::query(
            "INSERT INTO user_device_keys (tenant_id, user_id, jkt) \
             VALUES ((SELECT gw_tenant()), (SELECT gw_user()), $1) \
             ON CONFLICT (tenant_id, user_id, jkt) DO NOTHING",
        )
        .bind(jkt)
        .execute(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;

        tracing::warn!(
            audit = true,
            severity = "HIGH",
            event = "dpop_device_key_registered",
            tenant = %authed.tenant(),
            user = %authed.user(),
            jkt = %jkt,
            source_ip = source_ip.unwrap_or("unknown"),
            evicted = evict,
            "dpop device key registered (new device; oldest evicted if over cap)"
        );
        Ok(())
    }

    pub async fn scope_raw<'a>(&'a self, tenant: TenantId, user: UserId) -> Result<ScopedDb<'a>> {
        let mut tx = self.pool.begin().await?;
        let tenant_str = tenant.as_uuid().to_string();
        let user_str = user.as_uuid().to_string();

        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(&tenant_str)
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('app.user_id', $1, true)")
            .bind(&user_str)
            .execute(&mut *tx)
            .await?;

        Ok(ScopedDb { tx })
    }

    pub async fn scope_mcp_server_purge<'a>(
        &'a self,
        tenant: TenantId,
        mcp_server_id: &str,
    ) -> Result<ScopedDb<'a>> {
        let mut tx = self.pool.begin().await?;

        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.as_uuid().to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('app.user_id', $1, true)")
            .bind(uuid::Uuid::nil().to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('app.mcp_server_purge', $1, true)")
            .bind(mcp_server_id)
            .execute(&mut *tx)
            .await?;

        Ok(ScopedDb { tx })
    }

    pub async fn scope_session_retention_purge<'a>(
        &'a self,
        tenant: TenantId,
        cutoff: chrono::DateTime<chrono::Utc>,
    ) -> Result<ScopedDb<'a>> {
        let mut tx = self.pool.begin().await?;

        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.as_uuid().to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('app.user_id', $1, true)")
            .bind(uuid::Uuid::nil().to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('app.session_retention_cutoff', $1, true)")
            .bind(cutoff.to_rfc3339())
            .execute(&mut *tx)
            .await?;

        Ok(ScopedDb { tx })
    }
}

pub struct ScopedDb<'a> {
    tx: Transaction<'a, Postgres>,
}

impl<'a> ScopedDb<'a> {
    pub fn tx(&mut self) -> &mut Transaction<'a, Postgres> {
        &mut self.tx
    }

    pub async fn commit(self) -> Result<()> {
        self.tx.commit().await?;
        Ok(())
    }

    pub async fn rollback(self) -> Result<()> {
        self.tx.rollback().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_eviction_when_under_cap() {
        assert_eq!(device_keys_to_evict(0, 5), 0);
        assert_eq!(device_keys_to_evict(1, 5), 0);
        assert_eq!(device_keys_to_evict(4, 5), 0);
    }

    #[test]
    fn evict_one_when_at_cap() {
        assert_eq!(device_keys_to_evict(5, 5), 1);
    }

    #[test]
    fn evict_surplus_when_over_cap() {
        assert_eq!(device_keys_to_evict(6, 5), 2);
        assert_eq!(device_keys_to_evict(8, 5), 4);
    }

    #[test]
    fn evict_handles_degenerate_zero_cap() {
        assert_eq!(device_keys_to_evict(0, 0), 0);
        assert_eq!(device_keys_to_evict(3, 0), 3);
    }

    #[test]
    fn production_cap_is_a_sane_small_bound() {
        const {
            assert!(MAX_DEVICE_KEYS_PER_USER > 0);
            assert!(MAX_DEVICE_KEYS_PER_USER <= 16);
        }
    }

    use crate::ids::{TenantId, UserId};
    use uuid::Uuid;

    async fn connect() -> Option<Db> {
        let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
        Some(Db::connect(&url, 4).await.expect("connect"))
    }

    async fn count_keys(db: &Db, authed: &AuthedUser) -> i64 {
        let mut scoped = db.scope(authed).await.expect("scope");
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM user_device_keys")
            .fetch_one(scoped.tx().as_mut())
            .await
            .expect("count");
        scoped.rollback().await.expect("rollback");
        n
    }

    async fn has_key(db: &Db, authed: &AuthedUser, jkt: &str) -> bool {
        let mut scoped = db.scope(authed).await.expect("scope");
        let found: Option<i32> =
            sqlx::query_scalar("SELECT 1 FROM user_device_keys WHERE jkt = $1 LIMIT 1")
                .bind(jkt)
                .fetch_optional(scoped.tx().as_mut())
                .await
                .expect("select");
        scoped.rollback().await.expect("rollback");
        found.is_some()
    }

    #[tokio::test]
    #[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
    async fn second_device_under_cap_self_registers_no_lockout() {
        let db = connect().await.expect("db");
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let authed = AuthedUser::for_test(tenant, user);

        db.bind_device_key_with_source(&authed, "jkt-A", Some("203.0.113.7"))
            .await
            .expect("first device registers");
        db.bind_device_key_with_source(&authed, "jkt-A", Some("203.0.113.7"))
            .await
            .expect("known key re-presentation accepts");
        db.bind_device_key_with_source(&authed, "jkt-B", Some("198.51.100.9"))
            .await
            .expect("second device must self-register, not hard-lock");

        assert!(has_key(&db, &authed, "jkt-A").await);
        assert!(has_key(&db, &authed, "jkt-B").await);
        assert_eq!(count_keys(&db, &authed).await, 2);
    }

    #[tokio::test]
    #[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
    async fn over_cap_evicts_oldest_and_accepts() {
        let db = connect().await.expect("db");
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let authed = AuthedUser::for_test(tenant, user);

        for i in 0..MAX_DEVICE_KEYS_PER_USER {
            db.bind_device_key_with_source(&authed, &format!("jkt-{i}"), Some("203.0.113.7"))
                .await
                .expect("fill to cap");
        }
        assert_eq!(
            count_keys(&db, &authed).await,
            MAX_DEVICE_KEYS_PER_USER as i64
        );
        assert!(
            has_key(&db, &authed, "jkt-0").await,
            "oldest present pre-evict"
        );

        db.bind_device_key_with_source(&authed, "jkt-new", Some("198.51.100.9"))
            .await
            .expect("over-cap registration must accept, not lock out");

        assert_eq!(
            count_keys(&db, &authed).await,
            MAX_DEVICE_KEYS_PER_USER as i64,
            "set stays bounded at the cap"
        );
        assert!(
            !has_key(&db, &authed, "jkt-0").await,
            "oldest must be evicted"
        );
        assert!(
            has_key(&db, &authed, "jkt-new").await,
            "new device registered"
        );
    }
}
