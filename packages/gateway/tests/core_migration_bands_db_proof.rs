use std::borrow::Cow;
use std::str::FromStr;

use anyhow::Context as _;
use gateway_core::migration_bands::{CORE_BAND, ENTERPRISE_BAND};
use sqlx::PgPool;
use sqlx::migrate::Migrator;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use uuid::Uuid;

const BREAK_GLASS_VERSION: i64 = 20;
const BREAK_GLASS_DESCRIPTION: &str = "rls break glass core tables";
const BREAK_GLASS_SHA384: &str = "87a8411c7878f66489e518a39b6e4015f8d2562cca1342559954e694467556ac2caa0bb1337dd7cf2a95dc09d9eb96c3";
const BREAK_GLASS_TABLES: [&str; 8] = [
    "chat_sessions",
    "chat_messages",
    "user_credentials",
    "chat_folders",
    "chat_shares",
    "chat_message_attachments",
    "user_device_keys",
    "chat_message_tool_events",
];

fn core_set() -> Migrator {
    let mut migrator = ellmgate_gateway::db::core_migrator();
    migrator.set_ignore_missing(true);
    migrator
}

fn core_set_where(keep: impl Fn(i64) -> bool) -> Migrator {
    let mut migrator = core_set();
    let kept: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|migration| keep(migration.version))
        .cloned()
        .collect();
    migrator.migrations = Cow::Owned(kept);
    migrator
}

#[test]
fn the_core_set_carries_0020_byte_for_byte_as_the_enterprise_set_applied_it() {
    let migrator = core_set();
    let migration = migrator
        .iter()
        .find(|migration| migration.version == BREAK_GLASS_VERSION)
        .expect("the core set carries version 20");
    assert_eq!(migration.description, BREAK_GLASS_DESCRIPTION);
    assert_eq!(hex::encode(&migration.checksum), BREAK_GLASS_SHA384);
}

#[test]
fn version_20_belongs_to_the_core_band_only() {
    assert!(CORE_BAND.admits(BREAK_GLASS_VERSION));
    assert!(!ENTERPRISE_BAND.admits(BREAK_GLASS_VERSION));
}

struct Scratch {
    admin: PgPool,
    pool: PgPool,
    schema: String,
}

impl Scratch {
    async fn open() -> anyhow::Result<Option<Self>> {
        let Some(url) = std::env::var("GATEWAY_TEST_DATABASE_URL")
            .ok()
            .filter(|url| !url.trim().is_empty())
        else {
            return Ok(None);
        };
        let admin = PgPoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .context("connect")?;
        let schema = format!("mig_{}", Uuid::new_v4().simple());
        sqlx::query(&format!("CREATE SCHEMA {schema}"))
            .execute(&admin)
            .await
            .context("scratch schema")?;
        let options = PgConnectOptions::from_str(&url)
            .context("database url")?
            .options([("search_path", format!("{schema},public"))]);
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .context("scratch connect")?;
        Ok(Some(Self {
            admin,
            pool,
            schema,
        }))
    }

    async fn ledger_rows(&self, version: i64) -> anyhow::Result<Vec<(Vec<u8>, String)>> {
        sqlx::query_as(&format!(
            "SELECT checksum, installed_on::text FROM {}._sqlx_migrations WHERE version = $1",
            self.schema
        ))
        .bind(version)
        .fetch_all(&self.admin)
        .await
        .context("ledger")
    }

    async fn break_glass_policies(&self) -> anyhow::Result<i64> {
        let names: Vec<String> = BREAK_GLASS_TABLES
            .iter()
            .map(|table| format!("{table}_break_glass"))
            .collect();
        sqlx::query_scalar(
            "SELECT count(*) FROM pg_policies WHERE schemaname = $1 AND policyname = ANY($2)",
        )
        .bind(&self.schema)
        .bind(&names)
        .fetch_one(&self.admin)
        .await
        .context("policies")
    }

    async fn close(self) -> anyhow::Result<()> {
        self.pool.close().await;
        sqlx::query(&format!("DROP SCHEMA {} CASCADE", self.schema))
            .execute(&self.admin)
            .await
            .context("drop scratch schema")?;
        Ok(())
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL for a role that may create schemas"]
async fn a_fresh_community_database_applies_0020() -> anyhow::Result<()> {
    let Some(scratch) = Scratch::open().await? else {
        return Ok(());
    };
    core_set()
        .run(&scratch.pool)
        .await
        .context("core migrate")?;
    let rows = scratch.ledger_rows(BREAK_GLASS_VERSION).await?;
    assert_eq!(rows.len(), 1);
    assert_eq!(hex::encode(&rows[0].0), BREAK_GLASS_SHA384);
    assert_eq!(scratch.break_glass_policies().await?, 8);
    scratch.close().await
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL for a role that may create schemas"]
async fn an_enterprise_database_that_already_applied_0020_upgrades_without_rerunning_it()
-> anyhow::Result<()> {
    let Some(scratch) = Scratch::open().await? else {
        return Ok(());
    };
    core_set_where(|version| version != BREAK_GLASS_VERSION)
        .run(&scratch.pool)
        .await
        .context("the former core set")?;
    core_set_where(|version| version == BREAK_GLASS_VERSION)
        .run(&scratch.pool)
        .await
        .context("0020 as the Enterprise set applied it")?;
    let before = scratch.ledger_rows(BREAK_GLASS_VERSION).await?;
    assert_eq!(before.len(), 1);

    core_set()
        .run(&scratch.pool)
        .await
        .context("the new core set")?;

    let after = scratch.ledger_rows(BREAK_GLASS_VERSION).await?;
    assert_eq!(after, before, "0020 is neither re-run nor re-recorded");
    assert_eq!(scratch.break_glass_policies().await?, 8);
    scratch.close().await
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL for a role that may create schemas"]
async fn a_community_database_migrated_before_the_move_picks_up_0020() -> anyhow::Result<()> {
    let Some(scratch) = Scratch::open().await? else {
        return Ok(());
    };
    core_set_where(|version| version != BREAK_GLASS_VERSION)
        .run(&scratch.pool)
        .await
        .context("the former core set")?;
    assert_eq!(scratch.break_glass_policies().await?, 0);

    core_set()
        .run(&scratch.pool)
        .await
        .context("the new core set")?;

    assert_eq!(scratch.ledger_rows(BREAK_GLASS_VERSION).await?.len(), 1);
    assert_eq!(scratch.break_glass_policies().await?, 8);
    scratch.close().await
}
