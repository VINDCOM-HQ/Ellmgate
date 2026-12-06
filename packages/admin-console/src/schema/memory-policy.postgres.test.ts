import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const memoryPolicyMigration = join(migrationsDir, "0223_workspace_memory_policy.sql")
const memoryPolicyRollback = join(migrationsDir, "rollback/0223_workspace_memory_policy.down.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_memory_policy_${suffix}`
const appRole = `memory_policy_rls_test_${suffix}`

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function databaseUrl(name: string): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!/test/i.test(configuredUrl()?.pathname ?? "")) return false
  const sql = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = existsSync(memoryPolicyMigration) && (await serverReachable())

if (!available) {
  console.warn("[memory-policy.postgres] skipped: needs reachable Postgres with a test DATABASE_URL")
}

async function applyMigration(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

async function rejection(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run()
  } catch (error) {
    const { code, constraint_name } = error as { code?: string; constraint_name?: string }
    return { code, constraint: constraint_name }
  }
  return {}
}

async function asTenant<T>(sql: postgres.Sql, tenantId: string, run: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    return run(tx)
  })
}

describe.skipIf(!available)("0223 workspace memory policy: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("migrates idempotently, rolls back, defaults off, enforces checks and keeps tenants apart", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
      await admin.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    } finally {
      await admin.end()
    }

    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      const [database] = await sql`SELECT current_database() AS name`
      expect(database?.name).toBe(scratchDatabase)
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
      const [createFunction] = parseMigrationStatements(readFileSync(rlsFunctionMigration, "utf8"))
      if (!createFunction) throw new Error("0175 no longer starts with the tenant RLS function")
      await sql.unsafe(createFunction)

      await applyMigration(sql, memoryPolicyMigration)
      await applyMigration(sql, memoryPolicyMigration)

      await sql`CREATE TABLE IF NOT EXISTS "__migrations" ("name" text PRIMARY KEY)`
      await sql`INSERT INTO "__migrations" ("name") VALUES ('0223_workspace_memory_policy')`
      await applyMigration(sql, memoryPolicyRollback)
      const [dropped] = await sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = 'memory_policy'`
      expect(dropped).toEqual({ tables: 0 })
      const [unrecorded] =
        await sql`SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0223_workspace_memory_policy'`
      expect(unrecorded).toEqual({ rows: 0 })

      await applyMigration(sql, memoryPolicyMigration)

      const [rls] = await sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'memory_policy'`
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      const policies = await sql`SELECT policyname FROM pg_policies WHERE tablename = 'memory_policy'`
      expect(policies.map((row) => row.policyname)).toEqual(["memory_policy_tenant_isolation"])

      const tenantA = randomUUID()
      const tenantB = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${tenantA}), (${tenantB})`
      await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "memory_policy" TO "${appRole}"`)

      const [defaults] = await sql`
        INSERT INTO memory_policy (tenant_id) VALUES (${tenantA})
        RETURNING enabled, retention_days, max_facts_per_workspace, disallowed_halls, digest_tokens
      `
      expect(defaults).toEqual({
        enabled: false,
        retention_days: 0,
        max_facts_per_workspace: 0,
        disallowed_halls: [],
        digest_tokens: 200,
      })

      expect(await rejection(() => sql`INSERT INTO memory_policy (tenant_id) VALUES (${tenantA})`)).toEqual({
        code: "23505",
        constraint: "memory_policy_tenant_uniq",
      })

      const insertB = (column: string, value: string) =>
        sql.unsafe(`INSERT INTO memory_policy (tenant_id, ${column}) VALUES ($1, ${value})`, [tenantB])
      const valuesCheck = { code: "23514", constraint: "memory_policy_values_check" }
      expect(await rejection(() => insertB("retention_days", "-1"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("retention_days", "3651"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("max_facts_per_workspace", "100001"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("digest_tokens", "2001"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("disallowed_halls", `'{"a":1}'::jsonb`))).toEqual(valuesCheck)
      expect(
        await rejection(() => insertB("disallowed_halls", "(SELECT jsonb_agg(g::text) FROM generate_series(1, 65) g)")),
      ).toEqual(valuesCheck)

      await asTenant(sql, tenantB, async (tx) => {
        await tx`
          INSERT INTO memory_policy (tenant_id, enabled, disallowed_halls)
          VALUES (${tenantB}, true, ${tx.json(["personal"])})
        `
      })

      const seenByA = await asTenant(sql, tenantA, (tx) => tx`SELECT tenant_id::text AS tenant FROM memory_policy`)
      expect(seenByA.map((row) => row.tenant)).toEqual([tenantA])

      expect(
        await rejection(() =>
          asTenant(
            sql,
            tenantA,
            (tx) => tx`INSERT INTO memory_policy (tenant_id) VALUES (${tenantB}) ON CONFLICT DO NOTHING`,
          ),
        ),
      ).toEqual({ code: "42501", constraint: undefined })

      const updated = await asTenant(
        sql,
        tenantA,
        (tx) => tx`UPDATE memory_policy SET enabled = false WHERE tenant_id = ${tenantB} RETURNING id`,
      )
      expect(updated.length).toBe(0)

      const unscoped = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        return tx`SELECT id FROM memory_policy`
      })
      expect(unscoped.length).toBe(0)

      await sql`DELETE FROM tenant WHERE id = ${tenantB}`
      const [cascade] = await sql`SELECT count(*)::int AS rows FROM memory_policy WHERE tenant_id = ${tenantB}`
      expect(cascade).toEqual({ rows: 0 })
    } finally {
      await sql.end()
    }
  }, 60_000)
})
