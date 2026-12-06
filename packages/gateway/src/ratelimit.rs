use std::sync::Arc;

use redis::aio::ConnectionManager;
use tracing::{error, warn};

use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

const USER_WINDOW_SECS: i64 = 60;
const TENANT_WINDOW_SECS: i64 = 60;

#[derive(Clone, Debug)]
pub struct RateLimitConfig {
    pub per_user_per_minute: u32,
    pub per_tenant_per_minute: u32,
    pub requests_per_user_per_minute: u32,
    pub requests_per_tenant_per_minute: u32,
    pub bytes_per_user_per_minute: u64,
    pub bytes_per_tenant_per_minute: u64,
    pub fail_open: bool,
}

impl Default for RateLimitConfig {
    fn default() -> Self {
        Self {
            per_user_per_minute: 60,
            per_tenant_per_minute: 1000,
            requests_per_user_per_minute: 300,
            requests_per_tenant_per_minute: 5000,
            bytes_per_user_per_minute: 200 * 1024 * 1024,
            bytes_per_tenant_per_minute: 2 * 1024 * 1024 * 1024,
            fail_open: false,
        }
    }
}

pub type EpochSecondsClock = fn() -> Result<i64>;

#[derive(Clone)]
pub struct RateLimiter {
    redis: ConnectionManager,
    config: Arc<RateLimitConfig>,
    clock: EpochSecondsClock,
}

impl RateLimiter {
    pub fn new(redis: ConnectionManager, config: RateLimitConfig) -> Self {
        Self {
            redis,
            config: Arc::new(config),
            clock: now_epoch_secs,
        }
    }

    #[must_use]
    pub fn with_clock(self, clock: EpochSecondsClock) -> Self {
        Self { clock, ..self }
    }

    fn current_minute(&self) -> Result<i64> {
        Ok((self.clock)()? / 60)
    }

    #[must_use]
    pub fn redis(&self) -> &ConnectionManager {
        &self.redis
    }

    pub async fn check_chat(&self, tenant: TenantId, user: UserId) -> Result<()> {
        let now_minute = self.current_minute()?;
        let user_key = format!("ibgw:rl:t:{}:u:{}:{}", tenant, user, now_minute);
        let tenant_key = format!("ibgw:rl:t:{}:all:{}", tenant, now_minute);

        let mut conn = self.redis.clone();

        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCR")
            .arg(&user_key)
            .cmd("EXPIRE")
            .arg(&user_key)
            .arg(USER_WINDOW_SECS)
            .cmd("INCR")
            .arg(&tenant_key)
            .cmd("EXPIRE")
            .arg(&tenant_key)
            .arg(TENANT_WINDOW_SECS)
            .query_async::<(i64, i64, i64, i64)>(&mut conn)
            .await;

        let (user_count, tenant_count) = match pipeline_result {
            Ok((uc, _, tc, _)) => (uc, tc),
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "rate-limit redis error — failing OPEN (opt-in)");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "rate-limit redis error — failing CLOSED with 429");
                return Err(GatewayError::RateLimited);
            }
        };

        if user_count > i64::from(self.config.per_user_per_minute)
            || tenant_count > i64::from(self.config.per_tenant_per_minute)
        {
            return Err(GatewayError::RateLimited);
        }

        Ok(())
    }

    pub async fn check_request(&self, tenant: TenantId, user: UserId) -> Result<()> {
        let now_minute = self.current_minute()?;
        let user_key = format!("ibgw:rl:req:t:{}:u:{}:{}", tenant, user, now_minute);
        let tenant_key = format!("ibgw:rl:req:t:{}:all:{}", tenant, now_minute);

        let mut conn = self.redis.clone();

        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCR")
            .arg(&user_key)
            .cmd("EXPIRE")
            .arg(&user_key)
            .arg(USER_WINDOW_SECS)
            .cmd("INCR")
            .arg(&tenant_key)
            .cmd("EXPIRE")
            .arg(&tenant_key)
            .arg(TENANT_WINDOW_SECS)
            .query_async::<(i64, i64, i64, i64)>(&mut conn)
            .await;

        let (user_count, tenant_count) = match pipeline_result {
            Ok((uc, _, tc, _)) => (uc, tc),
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "rate-limit (request) redis error — failing OPEN (opt-in)");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "rate-limit (request) redis error — failing CLOSED with 429");
                return Err(GatewayError::RateLimited);
            }
        };

        if user_count > i64::from(self.config.requests_per_user_per_minute)
            || tenant_count > i64::from(self.config.requests_per_tenant_per_minute)
        {
            return Err(GatewayError::RateLimited);
        }

        Ok(())
    }

    pub async fn check_bytes(&self, tenant: TenantId, user: UserId, bytes: u64) -> Result<()> {
        if bytes == 0 {
            return Ok(());
        }
        let now_minute = self.current_minute()?;
        let user_key = format!("ibgw:rl:b:t:{}:u:{}:{}", tenant, user, now_minute);
        let tenant_key = format!("ibgw:rl:b:t:{}:all:{}", tenant, now_minute);

        let mut conn = self.redis.clone();
        let increment = bytes.min(u64::try_from(i64::MAX).unwrap_or(u64::MAX));
        let increment_i = increment as i64;

        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCRBY")
            .arg(&user_key)
            .arg(increment_i)
            .cmd("EXPIRE")
            .arg(&user_key)
            .arg(USER_WINDOW_SECS)
            .cmd("INCRBY")
            .arg(&tenant_key)
            .arg(increment_i)
            .cmd("EXPIRE")
            .arg(&tenant_key)
            .arg(TENANT_WINDOW_SECS)
            .query_async::<(i64, i64, i64, i64)>(&mut conn)
            .await;

        let (user_bytes, tenant_bytes) = match pipeline_result {
            Ok((ub, _, tb, _)) => (ub as u64, tb as u64),
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "rate-limit (bytes) redis error — failing OPEN (opt-in)");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "rate-limit (bytes) redis error — failing CLOSED with 429");
                return Err(GatewayError::RateLimited);
            }
        };

        if user_bytes > self.config.bytes_per_user_per_minute
            || tenant_bytes > self.config.bytes_per_tenant_per_minute
        {
            return Err(GatewayError::RateLimited);
        }

        Ok(())
    }

    pub async fn check_mcp_operation(
        &self,
        tenant: TenantId,
        principal: &str,
        operation: &str,
        limit_rpm: u32,
    ) -> Result<()> {
        let now_minute = self.current_minute()?;
        let key = format!("ibgw:rl:mcp:{operation}:t:{tenant}:p:{principal}:{now_minute}");
        let mut conn = self.redis.clone();
        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCR")
            .arg(&key)
            .cmd("EXPIRE")
            .arg(&key)
            .arg(USER_WINDOW_SECS)
            .query_async::<(i64, i64)>(&mut conn)
            .await;

        let count = match pipeline_result {
            Ok((c, _)) => c as u32,
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "mcp rate-limit redis error — failing OPEN (opt-in)");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "mcp rate-limit redis error — failing CLOSED with 429");
                return Err(GatewayError::RateLimited);
            }
        };

        if count > limit_rpm {
            return Err(GatewayError::RateLimited);
        }
        Ok(())
    }

    pub async fn check_integration_key(&self, key_id: uuid::Uuid, limit_rpm: u32) -> Result<()> {
        let now_minute = self.current_minute()?;
        let key = format!("ibgw:rl:ik:{key_id}:{now_minute}");
        let mut conn = self.redis.clone();
        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCR")
            .arg(&key)
            .cmd("EXPIRE")
            .arg(&key)
            .arg(USER_WINDOW_SECS)
            .query_async::<(i64, i64)>(&mut conn)
            .await;

        let count = match pipeline_result {
            Ok((c, _)) => c as u32,
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "integration-key rate-limit redis error — failing OPEN (opt-in)");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "integration-key rate-limit redis error — failing CLOSED with 429");
                return Err(GatewayError::RateLimited);
            }
        };

        if count > limit_rpm {
            return Err(GatewayError::RateLimited);
        }
        Ok(())
    }

    pub async fn get_json<T>(&self, key: &str) -> Option<T>
    where
        T: serde::de::DeserializeOwned,
    {
        let mut conn = self.redis.clone();
        let val: std::result::Result<Option<String>, redis::RedisError> =
            redis::cmd("GET").arg(key).query_async(&mut conn).await;
        match val {
            Ok(Some(s)) => serde_json::from_str(&s).ok(),
            _ => None,
        }
    }

    pub async fn set_json<T>(&self, key: &str, value: &T, ttl_secs: i64)
    where
        T: serde::Serialize,
    {
        let Ok(payload) = serde_json::to_string(value) else {
            return;
        };
        let mut conn = self.redis.clone();
        let _: std::result::Result<(), redis::RedisError> = redis::cmd("SETEX")
            .arg(key)
            .arg(ttl_secs)
            .arg(payload)
            .query_async(&mut conn)
            .await;
    }

    pub async fn check_web_operation(
        &self,
        tenant: TenantId,
        principal: &str,
        operation: &str,
        limit_rpm: u32,
    ) -> Result<()> {
        self.check_web_units(tenant, principal, operation, 1, limit_rpm)
            .await
    }

    pub async fn check_web_units(
        &self,
        tenant: TenantId,
        principal: &str,
        operation: &str,
        units: u32,
        limit_per_minute: u32,
    ) -> Result<()> {
        let now_minute = self.current_minute()?;
        let key = format!("ibgw:rl:web:{operation}:t:{tenant}:p:{principal}:{now_minute}");
        let mut conn = self.redis.clone();
        let pipeline_result = redis::pipe()
            .atomic()
            .cmd("INCRBY")
            .arg(&key)
            .arg(units)
            .cmd("EXPIRE")
            .arg(&key)
            .arg(USER_WINDOW_SECS)
            .query_async::<(i64, i64)>(&mut conn)
            .await;
        let count = match pipeline_result {
            Ok((c, _)) => c as u32,
            Err(e) if self.config.fail_open => {
                warn!(error = %e, "web rate-limit redis error, failing open by operator opt-in");
                return Ok(());
            }
            Err(e) => {
                error!(error = %e, "web rate-limit redis error, failing closed with 429");
                return Err(GatewayError::RateLimited);
            }
        };
        if count > limit_per_minute {
            return Err(GatewayError::RateLimited);
        }
        Ok(())
    }
}

fn now_epoch_secs() -> Result<i64> {
    use std::time::UNIX_EPOCH;
    crate::clock::system_time()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("clock before UNIX epoch")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    async fn redis_conn() -> Option<ConnectionManager> {
        let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
        let client = redis::Client::open(url).ok()?;
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            ConnectionManager::new(client),
        )
        .await
        .ok()?
        .ok()
    }

    macro_rules! require_redis {
        () => {
            match redis_conn().await {
                Some(c) => c,
                None => {
                    eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
                    return;
                }
            }
        };
    }

    fn fresh_ids() -> (TenantId, UserId) {
        (TenantId::new(Uuid::now_v7()), UserId::new(Uuid::now_v7()))
    }

    const FROZEN_EPOCH_SECS: i64 = 1_900_000_020;

    fn frozen_epoch() -> Result<i64> {
        Ok(FROZEN_EPOCH_SECS)
    }

    fn last_second_of_a_minute() -> Result<i64> {
        Ok(1_900_000_019)
    }

    fn first_second_of_the_next_minute() -> Result<i64> {
        Ok(1_900_000_020)
    }

    fn limiter(conn: ConnectionManager, cfg: RateLimitConfig) -> RateLimiter {
        RateLimiter::new(conn, cfg).with_clock(frozen_epoch)
    }

    #[tokio::test]
    async fn the_budget_resets_when_the_clock_enters_the_next_minute_window() {
        let conn = require_redis!();
        let cfg = RateLimitConfig {
            requests_per_user_per_minute: 1,
            requests_per_tenant_per_minute: 10_000,
            ..RateLimitConfig::default()
        };
        let closing =
            RateLimiter::new(conn.clone(), cfg.clone()).with_clock(last_second_of_a_minute);
        let opening = RateLimiter::new(conn, cfg).with_clock(first_second_of_the_next_minute);
        let (tenant, user) = fresh_ids();

        closing
            .check_request(tenant, user)
            .await
            .expect("first request of the window");
        assert!(matches!(
            closing.check_request(tenant, user).await,
            Err(GatewayError::RateLimited)
        ));
        opening
            .check_request(tenant, user)
            .await
            .expect("the next minute window starts with a fresh budget");
    }

    #[test]
    fn default_request_budget_is_generous_and_separate_from_chat() {
        let cfg = RateLimitConfig::default();
        assert!(cfg.requests_per_user_per_minute >= cfg.per_user_per_minute);
        assert_eq!(cfg.requests_per_user_per_minute, 300);
        assert!(cfg.requests_per_tenant_per_minute >= cfg.per_tenant_per_minute);
        assert_eq!(cfg.per_user_per_minute, 60);
    }

    #[tokio::test]
    async fn check_request_allows_legitimate_fan_out_under_budget() {
        let conn = require_redis!();
        let rl = limiter(
            conn,
            RateLimitConfig {
                requests_per_user_per_minute: 10,
                requests_per_tenant_per_minute: 10_000,
                ..RateLimitConfig::default()
            },
        );
        let (tenant, user) = fresh_ids();
        for _ in 0..10 {
            rl.check_request(tenant, user)
                .await
                .expect("requests within budget must pass");
        }
    }

    #[tokio::test]
    async fn check_mcp_operation_bounds_each_principal_and_each_operation_separately() {
        let conn = require_redis!();
        let rl = limiter(conn, RateLimitConfig::default());
        let (tenant, _) = fresh_ids();
        let alice = format!("user:{}", Uuid::now_v7());
        let bob = format!("user:{}", Uuid::now_v7());

        for _ in 0..3 {
            rl.check_mcp_operation(tenant, &alice, "call", 3)
                .await
                .expect("calls within budget must pass");
        }
        assert!(
            matches!(
                rl.check_mcp_operation(tenant, &alice, "call", 3).await,
                Err(GatewayError::RateLimited)
            ),
            "a principal past its mcp call budget must be rate-limited"
        );

        rl.check_mcp_operation(tenant, &alice, "inventory", 3)
            .await
            .expect("the inventory budget is separate from the call budget");

        rl.check_mcp_operation(tenant, &bob, "call", 3)
            .await
            .expect("one principal's flood must not spend another's budget");
    }

    #[test]
    fn check_mcp_operation_fails_closed_on_a_redis_outage() {
        let source = include_str!("ratelimit.rs");
        let body = source
            .split("pub async fn check_mcp_operation(")
            .nth(1)
            .and_then(|rest| rest.split("pub async fn check_integration_key(").next())
            .expect("check_mcp_operation body");
        let closed = body
            .find("failing CLOSED")
            .expect("the redis error arm must fail closed");
        assert!(
            body[closed..].starts_with("failing CLOSED with 429"),
            "a redis outage must return 429, never admit the call"
        );
        let opt_in = body
            .find("failing OPEN")
            .expect("the fail-open arm exists as an explicit operator opt-in");
        assert!(
            body[..opt_in].contains("self.config.fail_open"),
            "failing open must be gated on the operator's explicit opt-in"
        );
        assert!(body.contains("if count > limit_rpm {"));
    }

    #[tokio::test]
    async fn check_request_blocks_per_user_flood() {
        let conn = require_redis!();
        let rl = limiter(
            conn,
            RateLimitConfig {
                requests_per_user_per_minute: 3,
                requests_per_tenant_per_minute: 10_000,
                ..RateLimitConfig::default()
            },
        );
        let (tenant, user) = fresh_ids();
        for _ in 0..3 {
            rl.check_request(tenant, user).await.expect("under limit");
        }
        let over = rl.check_request(tenant, user).await;
        assert!(
            matches!(over, Err(GatewayError::RateLimited)),
            "request flood must be rate-limited, got {over:?}"
        );
    }

    #[tokio::test]
    async fn check_request_blocks_per_tenant_flood_across_users() {
        let conn = require_redis!();
        let rl = limiter(
            conn,
            RateLimitConfig {
                requests_per_user_per_minute: 10_000,
                requests_per_tenant_per_minute: 2,
                ..RateLimitConfig::default()
            },
        );
        let tenant = TenantId::new(Uuid::now_v7());
        let u1 = UserId::new(Uuid::now_v7());
        let u2 = UserId::new(Uuid::now_v7());
        rl.check_request(tenant, u1)
            .await
            .expect("1st under tenant limit");
        rl.check_request(tenant, u2)
            .await
            .expect("2nd under tenant limit");
        let over = rl.check_request(tenant, UserId::new(Uuid::now_v7())).await;
        assert!(
            matches!(over, Err(GatewayError::RateLimited)),
            "tenant-wide flood must be rate-limited, got {over:?}"
        );
    }

    #[tokio::test]
    async fn check_request_uses_distinct_namespace_from_chat() {
        let conn = require_redis!();
        let rl = limiter(
            conn,
            RateLimitConfig {
                requests_per_user_per_minute: 1,
                requests_per_tenant_per_minute: 10_000,
                per_user_per_minute: 5,
                per_tenant_per_minute: 10_000,
                ..RateLimitConfig::default()
            },
        );
        let (tenant, user) = fresh_ids();
        rl.check_request(tenant, user)
            .await
            .expect("1st request ok");
        assert!(
            matches!(
                rl.check_request(tenant, user).await,
                Err(GatewayError::RateLimited)
            ),
            "broad request budget should now be exhausted"
        );
        rl.check_chat(tenant, user)
            .await
            .expect("chat budget must be independent of the broad request budget");
    }

    #[tokio::test]
    async fn check_integration_key_blocks_over_rpm() {
        let conn = require_redis!();
        let rl = limiter(conn, RateLimitConfig::default());
        let key_id = Uuid::now_v7();
        for _ in 0..3 {
            rl.check_integration_key(key_id, 3)
                .await
                .expect("under integration key limit");
        }
        let err = rl
            .check_integration_key(key_id, 3)
            .await
            .expect_err("over integration key limit");
        assert!(matches!(err, GatewayError::RateLimited));
    }

    #[tokio::test]
    async fn integration_key_rate_limit_keys_are_namespaced_per_key() {
        let conn = require_redis!();
        let rl = limiter(conn, RateLimitConfig::default());
        let key_a = Uuid::now_v7();
        let key_b = Uuid::now_v7();
        for _ in 0..2 {
            rl.check_integration_key(key_a, 2)
                .await
                .expect("key a under");
        }
        rl.check_integration_key(key_b, 2)
            .await
            .expect("key b has separate bucket");
    }
}
