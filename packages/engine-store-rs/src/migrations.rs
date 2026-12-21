use rusqlite::{Connection, TransactionBehavior, params};

use crate::error::{StoreError, StoreResult};
use crate::faults::{FaultLatch, map_sql};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const SCHEMA_VERSION: i64 = 2;

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial",
        sql: include_str!("schema/0001_initial.sql"),
    },
    Migration {
        version: 2,
        name: "harness_lesson",
        sql: include_str!("schema/0002_harness_lesson.sql"),
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchemaOutcome {
    Current { version: i64, applied: usize },
    Newer { found: i64, supported: i64 },
}

pub fn supported_version(migrations: &[Migration]) -> i64 {
    migrations
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}

pub fn validate(migrations: &[Migration]) -> StoreResult<()> {
    let ordered = migrations
        .iter()
        .enumerate()
        .all(|(index, migration)| i64::try_from(index + 1) == Ok(migration.version));
    if migrations.is_empty() || !ordered {
        return Err(StoreError::InvalidInput(
            "store migrations must be numbered 1, 2, 3 without gaps",
        ));
    }
    Ok(())
}

pub fn user_version(conn: &Connection, fault: &FaultLatch) -> StoreResult<i64> {
    map_sql(
        fault,
        conn.pragma_query_value(None, "user_version", |row| row.get(0)),
    )
}

pub(crate) struct MigrationRun<'a> {
    pub migrations: &'a [Migration],
    pub engine: &'a str,
    pub now_ms: i64,
    pub fresh_meta: &'a [(&'a str, String)],
}

pub(crate) fn apply(
    conn: &mut Connection,
    fault: &FaultLatch,
    run: &MigrationRun<'_>,
) -> StoreResult<SchemaOutcome> {
    validate(run.migrations)?;
    let supported = supported_version(run.migrations);
    let tx = map_sql(
        fault,
        conn.transaction_with_behavior(TransactionBehavior::Immediate),
    )?;
    let current = user_version(&tx, fault)?;
    if current > supported {
        return Ok(SchemaOutcome::Newer {
            found: current,
            supported,
        });
    }
    let pending: Vec<&Migration> = run
        .migrations
        .iter()
        .filter(|migration| migration.version > current)
        .collect();
    for migration in &pending {
        map_sql(fault, tx.execute_batch(migration.sql))?;
        map_sql(
            fault,
            tx.execute(
                "INSERT INTO schema_migration (version, applied_ms, engine) VALUES (?1, ?2, ?3)",
                params![migration.version, run.now_ms, run.engine],
            ),
        )?;
    }
    if current == 0 {
        for (key, value) in run.fresh_meta {
            map_sql(
                fault,
                tx.execute(
                    "INSERT INTO meta (key, value) VALUES (?1, ?2)",
                    params![key, value],
                ),
            )?;
        }
    }
    if !pending.is_empty() {
        map_sql(
            fault,
            tx.execute(
                "INSERT INTO meta (key, value) VALUES ('schema', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![supported.to_string()],
            ),
        )?;
        map_sql(fault, tx.pragma_update(None, "user_version", supported))?;
    }
    map_sql(fault, tx.commit())?;
    Ok(SchemaOutcome::Current {
        version: supported,
        applied: pending.len(),
    })
}
