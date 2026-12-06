# @vindcom/admin-console-core

The standalone database and tenant-RLS kernel extracted from the admin console.

It is deliberately **alias-free** and **`$env`-free** (no SvelteKit `$lib`/`$env` imports, no build-tool path aliases) so that two separate processes can import it directly:

- the SvelteKit admin console (`@vindcom/admin-console`).

Any process importing this module shares **one Postgres connection pool** and **one `AsyncLocalStorage` RLS instance** per process. That single-pool/single-ALS sharing is the whole point of the package: tenant row-level-security (RLS) scopes set by one part of the codebase are visible to every query in the same async context, with no risk of two divergent pool or storage instances created by alias resolution.

## What it provides

- `db()` / `readDb()`: lazily-initialised Drizzle clients over the primary and the optional read replica.
- `runInTenantRlsScope`: run work inside a transaction bound to a tenant, with the `app.tenant_id` GUC set so Postgres RLS policies apply.
- `withSystemRlsBypass`: run work with the `app.rls_bypass` GUC set, for trusted system operations that must see across tenants.
- `assertConsoleDatabaseRoles`: throws when the primary or a configured replica connects as a `SUPERUSER` or `BYPASSRLS` role, or with `row_security` off.
- `clock` (`now()`, `nowMs()`) and `sql-clock` (`sqlNow()`): the console's one wall clock for time-based controls, shared with the Enterprise console packages. Under the console's `vite dev` server only, it adds the offset in the file named by `ELLMGATE_TEST_CLOCK_OFFSET_FILE`; a `vite build` removes that code. `clock.test-support` (`startTestClock()`) moves it in tests. See [Console test clock](https://docs.ellmgate.ai).

## Configuration

| Variable            | Purpose                                | Default                 |
| ------------------- | -------------------------------------- | ----------------------- |
| `DATABASE_URL`      | Primary Postgres connection (required) | none, throws if unset   |
| `DATABASE_READ_URL` | Read-replica connection (optional)     | unset, replica disabled |

Both pools use `max: 10`, `idle_timeout: 20`, `connect_timeout: 10`.

For scripts that run outside a process with `DATABASE_URL` set, call `initDbForScripts(url)` before the first `db()` to inject the connection string.

## The single pool and single ALS

```mermaid
flowchart TB
  subgraph proc["One Node/Bun process"]
    subgraph core["@vindcom/admin-console-core (single module instance)"]
      als["AsyncLocalStorage<br/>(rls-scope-storage.ts)"]
      pool["Primary pool: db()<br/>postgres-js, max 10"]
      rpool["Replica pool: readDb()<br/>postgres-js, max 10"]
    end
    sk["SvelteKit admin console<br/>request handlers"]
  end

  sk -->|import| core

  als -->|active scope?| pool

  pool -->|app.tenant_id / app.rls_bypass GUCs| pg[("Primary Postgres<br/>RLS policies")]
  rpool --> replica[("Read replica")]
```

Every caller imports the one module, so it binds to the one `AsyncLocalStorage` and the one set of lazily-created pools. No alias indirection means no chance of a duplicate module instance with its own pool.

## API

### `db(): Database`

Returns the primary Drizzle client. If an RLS transaction is currently active in this async context (set by one of the scope helpers below), `db()` transparently returns that transaction client instead of the bare pool, so every query inside a scope automatically inherits the tenant GUCs. Outside a scope it returns the shared pool-backed client.

### `readDb(): Database`

Returns the read-replica Drizzle client. Throws if `DATABASE_READ_URL` is not configured. It is not RLS-scoped; the console uses it only to verify the replica's runtime role at startup.

### `runInTenantRlsScope(tenantId, fn)`

Opens a Postgres transaction on the primary, sets the transaction-local GUCs

```sql
SELECT set_config('app.tenant_id', $tenantId, true);
SELECT set_config('app.rls_bypass', 'false', true);
```

(the third `true` argument scopes each setting to the transaction), then runs `fn(tx)` inside a fresh RLS scope so nested `db()` calls reuse the same transaction. If a tenant scope is already active for a **different** tenant, it throws `RLS tenant context mismatch` rather than silently leaking across tenants. If a scope for the **same** tenant is active, it re-applies the GUCs and reuses the existing transaction.

### `withSystemRlsBypass(fn)`

Opens a transaction with

```sql
SELECT set_config('app.rls_bypass', 'true', true);
```

so RLS policies that honour the bypass GUC let the work see across tenants. Use this only for trusted system operations (migrations, cross-tenant maintenance), never for request-scoped tenant work. Like the tenant helpers, it reuses an already-active scope's transaction when one is present.

## RLS GUCs

The kernel never embeds tenant identifiers in SQL text; it sets two transaction-local Postgres settings that your RLS policies read:

- `app.tenant_id`: the current tenant; policies compare row tenant columns against `current_setting('app.tenant_id')`.
- `app.rls_bypass`: `'true'` only inside `withSystemRlsBypass`, otherwise `'false'`; policies that trust the bypass let trusted work cross tenant boundaries.

Both are set with the transaction-local flag, so they are discarded when the transaction ends and cannot leak into a pooled connection's next user.

## Read replica

`read-replica.ts` holds the optional replica client:

- `isReadReplicaUrlConfigured()` / `resolveReadDatabaseUrl()`: read `DATABASE_READ_URL`.
- `readDb()`: the lazily-created replica Drizzle client.
- `resetReadReplicaClientsForTests()`: clears cached replica clients between tests.

## Package facts

- Name: `@vindcom/admin-console-core`
- Runtime dependencies: `drizzle-orm`, `postgres` (postgres-js driver)
- No framework, alias, or `$env` dependencies by design.
- Tests: `bun test` (see `rls-scope-storage.test.ts`, `rls-break-glass.test.ts` and `db-runtime-role.test.ts`).
