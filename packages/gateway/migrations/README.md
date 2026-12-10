# Gateway migration version bands

The gateway runs **two** migration sets against **one** database:

| Set        | Directory                     | Runner                                                                               |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------------ |
| core       | `packages/gateway/migrations` | `sqlx::migrate!("./migrations")` in `packages/gateway/src/server.rs` (both editions) |
| enterprise | The Enterprise gateway crate  | Run through `Extensions.enterprise_migrator` (Enterprise binary only)                |

Both record into the single `_sqlx_migrations` ledger, keyed by version number.
`_sqlx_migrations` is hardcoded in `sqlx-postgres` (`src/migrate.rs`), so the two
sets cannot be given separate ledgers without hand-rolling sqlx's checksum,
locking and dirty-version bookkeeping.

If both sets claim one version, the second migrator to run finds that version
already recorded, compares its checksum against a different file, and aborts:

```text
Error: migrate
Caused by: migration 12 was previously applied but has been modified
```

The gateway then cannot start at all. `set_ignore_missing(true)` does not help:
it tolerates versions absent from disk, not two files claiming one version.

## The bands

Each set owns a reserved, disjoint version range. Collisions are therefore
structurally impossible rather than a matter of convention.

| Set        | Grandfathered | Reserved band    |
| ---------- | ------------- | ---------------- |
| core       | 1 to 11, 20   | **1000 to 1999** |
| enterprise | 12 to 19      | **2000 to 2999** |

The grandfathered ranges are the versions already applied in live databases.
They cannot move: renumbering them would orphan ledger rows and re-run migrations
against objects that already exist. Everything new goes in the reserved band.

## Adding a migration

Take the next free number in your set's reserved band:

- core: `1002_your_change.sql`, then `1003_...`, and so on
- enterprise: `2000_your_change.sql`, then `2001_...`, and so on

Never reuse a grandfathered version, and never take a number from the other
set's band. Within a band, four-digit numbers sort the same lexicographically
as numerically, which is what `scripts/setup-test-db.sh` relies on when it
applies `migrations/*.sql` in glob order.

## Enforcement

The contract lives in `packages/gateway/crates/core/src/migration_bands.rs`
(`CORE_BAND`, `ENTERPRISE_BAND`), which both crates depend on, and is enforced at
three points:

1. **Compile time.** `const _: () = assert!(CORE_BAND.reserved_last < ENTERPRISE_BAND.reserved_first)`
   makes overlapping band definitions a build error.
2. **Test time.** `packages/gateway/src/db.rs` (`migrations_guard`) and
   the Enterprise crate's migration tests each read **both**
   migration directories from disk and assert that every file sits in its own
   crate's band and that no version is claimed by both sets. They read the
   directories rather than a hand-written list, so a stray file fails the build
   rather than passing unnoticed.
3. **Boot time.** `main.rs` compares the compiled core and enterprise migrator
   version sets before running either, and fails with a precise message. This
   covers the case the tests cannot see: an enterprise crate shipped separately
   and version-skewed against core.

## History

### RLS break-glass for the core tables moves to core (0020)

Row-level security is a foundational control, so
`0020_rls_break_glass_core_tables.sql` moved from the enterprise set to this
directory, keeping its version, name and bytes. It touches only core tables
(created by 0001 to 0011), so the Community gateway now creates the eight
`*_break_glass` policies in both editions.

Why nothing re-runs: the ledger records a version and a SHA-384 checksum, not
which set applied it. An Enterprise database that already applied 0020 has a
row for version 20 with the same checksum, so the core migrator treats it as
applied; the enterprise migrator no longer lists 20, and `set_ignore_missing`
tolerates the recorded version. A database without 0020 (every Community
database) gets it on the next start; sqlx applies an unapplied version even
when higher versions are already recorded. The file's own header comment still
describes the enterprise numbering of the time; it cannot change without
changing the checksum.

`CORE_BAND` grandfathers 20 and `ENTERPRISE_BAND` no longer does. Tests:
`tests/core_migration_bands_db_proof.rs` (pinned checksum; a fresh Community
database applies 0020; a database migrated before the move picks it up; a
database that applied it in the old order is not re-run) and the Enterprise
migration tests (an Enterprise database migrated with the released enterprise
set upgrades with an unchanged ledger).

### Durable usage accounting (1005)

`1005_usage_outbox.sql` is a core Community migration, automatically included by
the gateway's existing `sqlx::migrate!("./migrations")` startup loader. The same
versioned loader handles clean installs and upgrades; operators do not run
outbox DDL manually. SQLx records the checksum and successful version in
`_sqlx_migrations`, and applies this migration transactionally. The migration
creates a new empty table and index; existing usage or session rows require no
backfill and remain unchanged.

`gateway_usage_outbox` retains encrypted per-call usage until the console
acknowledges delivery. Its unique `(tenant_id, user_id, event_key)` constraint
preserves delivery idempotency across retries and process restarts. Payloads
use the existing per-user key hierarchy and bind their event key as AEAD
associated data. Both application queries and forced RLS bind the worker to
the configured deployment tenant returned by the authenticated console
deployment endpoint; ordinary user scopes cannot read another user's queue.
The endpoint initializes a singleton immutable `gateway_deployment_binding`
anchor on first startup. Later startups validate that same UUID. RLS checks
the persisted anchor as well as the request scope, so a foreign scope cannot
read an accidentally imported foreign row. Changing the deployment identity
requires an explicit operator migration; it cannot be rebound by startup.

Failed records remain queued, with bounded exponential retry delays and no
automatic expiration. Acknowledged rows are deleted. A 100,000-record capacity
bound refuses new accounting admission rather than evicting undelivered rows.
The Prometheus endpoint exposes backlog, oldest pending age, enqueue/delivery
failures and accounting readiness without user, tenant or model labels.
Admission probes database writes; a subsequent enqueue failure fails the
request's terminal accounting result and retains budget debt. The durability
guarantee starts at the outbox commit: a process crash during a provider call
can still leave unknown usage protected only by its conservative reservation.

### Provisional usage (1006)

`1006_usage_provisional.sql` adds two tables. Both use the same deployment
tenant binding and forced RLS as the outbox, and both are writable only under
the usage-worker setting.

- `gateway_usage_instances` holds one liveness row per gateway process. Each
  process refreshes `heartbeat_at` every 30 s.
- `gateway_usage_provisional` holds one row per metered model call, written
  before the provider is called. Metered calls are chat, embeddings, session
  titles, compaction summaries, evaluation cases and the Enterprise Advisor;
  the auxiliary ones go through `reserve_auxiliary_usage`.

Everything that affects money is inside the payload sealed with per-user AEAD
(event key bound as associated data):

- the prompt estimate;
- the budget reservation;
- the idempotency key of the final record;
- the received-output checkpoint;
- the settlement flag;
- the lifecycle state, one of `open`, `finalized(settle tokens)` or
  `swept(estimate)`.

The plain `state` column mirrors the lifecycle state for indexing, with `dead`
added for dead-lettered rows. Other plain columns: `owner_instance`,
`attempts`, `next_attempt_at`, `lease_until`, `heartbeat_at` and `closed_at`.
Opening a row takes a per-user advisory lock and a bounded check of at most
1000 live rows per user (no unbounded `count(*)`).

How rows move:

- **Finalising** takes the tenant advisory lock, then the row lock. It writes
  the real outbox record and then either deletes the row or marks it
  `finalized` while settlement is pending. Finding a `swept` tombstone instead,
  it queues a `<key>:true-up` record for the difference.
- **The sweep** runs on any replica, as its own task beside delivery. It only
  takes rows whose owner instance has missed heartbeats for 2 minutes, or whose
  own heartbeat is 5 minutes old. It claims a row with a short lease and
  commits. It settles outside any transaction. It then converts the row in a
  new transaction, taking the same lock order as finalising.
- **Backoff and dead letters.** Claims back off exponentially. After 12 attempts
  a row is dead-lettered. It is first reported to the admin console audit trail
  as `gateway.usage_provisional.dead_lettered`; only once the console accepts
  that event is the row marked `dead`. The gateway also logs an event and
  increments a metric. Tombstones and dead letters are purged after 30 days, and stale
  instance rows after 24 hours.

The migration creates empty tables and needs no backfill. With it, the outbox
durability boundary above moves from the outbox commit to the moment before the
provider call, for every metered model call.

**Rollback.** 1006 only adds tables, so a gateway built before it ignores them,
and they can stay in place. Before downgrading, let every running gateway drain.
Then confirm that `SELECT count(*) FROM gateway_usage_provisional WHERE state IN
('open', 'finalized')` returns 0 (run it as the gateway role with the worker
setting). Rows left behind would never be swept by an older gateway, so their
reservations would stay held. To remove the tables entirely after that check,
drop `gateway_usage_provisional` and `gateway_usage_instances`, then delete
version 1006 from `_sqlx_migrations`.

The ignored tests in `src/usage_provisional_tests.rs` need one dedicated schema
and cover:

- the normal path, and the finalised-pending-settlement retry with real tokens;
- a kill before finalising, and live-owner protection;
- settlement backoff and retry, and dead-lettering;
- true-ups, including after delivery, and zero settlements;
- concurrent sweep and finalise without deadlock;
- discards, foreign-tenant refusal and a raw RLS negative control;
- the auxiliary path.

The two outbox tests below each need their own fresh schema or database.

The ignored tests in `src/usage_outbox_tests.rs` use a dedicated scratch
database and a non-superuser, non-BYPASSRLS owner. One exercises a clean install,
outage, restart and acknowledgement; the other migrates the prior schema with
representative session data, upgrades twice and checks preserved data and
one successful migration ledger entry.

Core `0012_mcp_user_credentials.sql` and `0013_mcp_oauth_transactions.sql`
collided with Enterprise migration versions 12 and 13, and are now `1000_`
and `1001_`. Moving them was
safe because the boot abort meant they had never successfully applied to any
database carrying the enterprise set.

They can, however, have applied at 12 and 13 on a community-only deployment
(built `--no-default-features`, where the enterprise migrator never runs). Two
things make that transition seamless:

- Both files are **idempotent** (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
  `DROP POLICY IF EXISTS` before each `CREATE POLICY`, `DROP TRIGGER IF EXISTS`
  before each `CREATE TRIGGER`), so re-applying them at their new versions is a
  no-op against objects that already exist. Their tables, columns, constraints
  and RLS policies are otherwise unchanged.
- `reconcile_relocated_core_migrations` removes the stale ledger rows for the
  relocated versions, matching on both version **and** description, so it can
  only ever remove a row this repository wrote as core and never an enterprise
  row. Without it, such a deployment could never activate Enterprise Edition:
  the enterprise migrator would find versions 12 and 13 recorded with the core
  files' checksums and abort.

### Per-user provider credentials (1008)

Model provider authentication supports the organisation's API keys and
provider-specific credentials only; there is no per-user provider sign-in.
Subscription OAuth (for example Claude Pro/Max or ChatGPT Plus/Pro) is not
supported. `1008_user_credentials_device_code_only.sql` deleted every
`user_credentials` row whose `auth_type` was not `device-code`. No gateway code
reads or writes `user_credentials` any more. The table stays because
`0020_rls_break_glass_core_tables.sql`, which is pinned byte for byte, adds a
policy to it and can still run after later migrations on a database migrated
before 0020 moved to the core band.

### Durable audit delivery (1011)

`1011_gateway_audit_outbox.sql` creates `gateway_audit_outbox`, the durable
queue for the audit events the console must receive: `gateway.chat.*`
outcomes, tool approval decisions, chat deletes and retention purges. It only
adds an empty table and index, so it needs no backfill, and it is idempotent
(`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `DROP POLICY IF
EXISTS` before `CREATE POLICY`).

- Rows carry the event kind, its idempotency key, the user id (nil for the
  system retention event) and the console body sealed with the per-user key
  hierarchy, bound to the kind and key as associated data. Bodies hold ids and
  counts only; no prompt, content or title is stored.
- Forced RLS binds every row to the `gateway_deployment_binding` anchor and the
  request tenant, and permits reads and writes only with the transaction
  setting `app.audit_outbox_worker`. User scopes cannot see or forge rows.
- A row is deleted only after the console answers `2xx`. The table is capped at
  200,000 rows by the gateway; at the cap new events are refused and counted,
  never old ones evicted.

**Rollback.** `rollback/1011_gateway_audit_outbox.down.sql` drops the table and
deletes version 1011 from `_sqlx_migrations`. Dropping it discards undelivered
audit events, so first let every gateway drain the outbox: stop traffic, wait
until `gateway_audit_pending` reads 0 on every replica (or `SELECT count(*)
FROM gateway_audit_outbox` returns 0 under the worker setting), then roll back.
A gateway built before 1011 ignores the table, so it can also stay in place.

Tests: `src/audit_outbox_tests.rs` checks the migration and rollback text;
`tests/audit_outbox_db_proof.rs` runs against a non-superuser, non-BYPASSRLS
owner with the migrations applied.
