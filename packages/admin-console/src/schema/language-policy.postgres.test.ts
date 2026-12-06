import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const languagePolicyMigration = join(migrationsDir, "0193_language_policy.sql")
const languagePolicyRollback = join(migrationsDir, "rollback/0193_language_policy.down.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_language_policy_${suffix}`
const appRole = `language_policy_rls_test_${suffix}`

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

const available = existsSync(languagePolicyMigration) && (await serverReachable())

if (!available) {
  console.warn("[language-policy.postgres] skipped: needs reachable Postgres with a test DATABASE_URL")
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

describe.skipIf(!available)("0193 language policy: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("migrates idempotently, rolls back, enforces checks and keeps tenants apart", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
      await admin.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    } finally {
      await admin.end()
    }

    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
      const [createFunction] = parseMigrationStatements(readFileSync(rlsFunctionMigration, "utf8"))
      if (!createFunction) throw new Error("0175 no longer starts with the tenant RLS function")
      await sql.unsafe(createFunction)

      await applyMigration(sql, languagePolicyMigration)
      await applyMigration(sql, languagePolicyMigration)

      await sql`CREATE TABLE IF NOT EXISTS "__migrations" ("name" text PRIMARY KEY)`
      await sql`INSERT INTO "__migrations" ("name") VALUES ('0193_language_policy')`
      await applyMigration(sql, languagePolicyRollback)
      const [dropped] = await sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = 'language_policy'`
      expect(dropped).toEqual({ tables: 0 })
      const [unrecorded] =
        await sql`SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0193_language_policy'`
      expect(unrecorded).toEqual({ rows: 0 })

      await applyMigration(sql, languagePolicyMigration)

      const [rls] = await sql`
        SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'language_policy'
      `
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      const policies = await sql`SELECT policyname FROM pg_policies WHERE tablename = 'language_policy'`
      expect(policies.map((row) => row.policyname)).toEqual(["language_policy_tenant_isolation"])

      const tenantA = randomUUID()
      const tenantB = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${tenantA}), (${tenantB})`
      await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "language_policy" TO "${appRole}"`)

      const [defaults] = await sql`
        INSERT INTO language_policy (tenant_id) VALUES (${tenantA})
        RETURNING language, spelling, formality, forbidden_characters, forbidden_phrases, style_guide, enabled
      `
      expect(defaults).toEqual({
        language: "en-US",
        spelling: null,
        formality: "neutral",
        forbidden_characters: [],
        forbidden_phrases: [],
        style_guide: "",
        enabled: false,
      })

      expect(await rejection(() => sql`INSERT INTO language_policy (tenant_id) VALUES (${tenantA})`)).toEqual({
        code: "23505",
        constraint: "language_policy_tenant_uniq",
      })

      const insertB = (overrides: string) =>
        sql.unsafe(
          `INSERT INTO language_policy (tenant_id, ${overrides.split("=")[0]}) VALUES ($1, ${overrides.split("=")[1]})`,
          [tenantB],
        )
      const valuesCheck = { code: "23514", constraint: "language_policy_values_check" }
      const listsCheck = { code: "23514", constraint: "language_policy_lists_check" }
      expect(await rejection(() => insertB("spelling='nz'"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("formality='rude'"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB("language='e'"))).toEqual(valuesCheck)
      expect(await rejection(() => insertB(`style_guide=repeat('a', 4001)`))).toEqual(valuesCheck)
      expect(await rejection(() => insertB(`forbidden_characters='{"a":1}'::jsonb`))).toEqual(listsCheck)
      expect(
        await rejection(() => insertB(`forbidden_phrases=(SELECT jsonb_agg(g::text) FROM generate_series(1, 101) g)`)),
      ).toEqual(listsCheck)

      await asTenant(sql, tenantB, async (tx) => {
        await tx`
          INSERT INTO language_policy (tenant_id, language, enabled, forbidden_characters)
          VALUES (${tenantB}, 'en-AU', true, ${tx.json(["—"])})
        `
      })

      const seenByA = await asTenant(sql, tenantA, (tx) => tx`SELECT tenant_id::text AS tenant FROM language_policy`)
      expect(seenByA.map((row) => row.tenant)).toEqual([tenantA])
      const seenByB = await asTenant(
        sql,
        tenantB,
        (tx) => tx`SELECT tenant_id::text AS tenant, language, forbidden_characters FROM language_policy`,
      )
      expect(seenByB.map((row) => ({ ...row }))).toEqual([
        { tenant: tenantB, language: "en-AU", forbidden_characters: ["—"] },
      ])

      expect(
        await rejection(() =>
          asTenant(
            sql,
            tenantA,
            (tx) => tx`INSERT INTO language_policy (tenant_id) VALUES (${tenantB}) ON CONFLICT DO NOTHING`,
          ),
        ),
      ).toEqual({ code: "42501", constraint: undefined })

      const updated = await asTenant(
        sql,
        tenantA,
        (tx) => tx`UPDATE language_policy SET language = 'en-GB' WHERE tenant_id = ${tenantB} RETURNING id`,
      )
      expect(updated.length).toBe(0)

      const deleted = await asTenant(
        sql,
        tenantA,
        (tx) => tx`DELETE FROM language_policy WHERE tenant_id = ${tenantB} RETURNING id`,
      )
      expect(deleted.length).toBe(0)

      const unscoped = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        return tx`SELECT id FROM language_policy`
      })
      expect(unscoped.length).toBe(0)

      await sql`DELETE FROM tenant WHERE id = ${tenantB}`
      const [cascade] = await sql`SELECT count(*)::int AS rows FROM language_policy WHERE tenant_id = ${tenantB}`
      expect(cascade).toEqual({ rows: 0 })
    } finally {
      await sql.end()
    }
  }, 60_000)
})
