import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const migrationsDir = join(import.meta.dir, "../../migrations")
const NAME = "0301_elevated_execution"
const forward = join(migrationsDir, `${NAME}.sql`)
const rollback = join(migrationsDir, "rollback", `${NAME}.down.sql`)
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_elevated_execution_${suffix}`
const appRole = `elevated_execution_rls_test_${suffix}`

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
  const sql = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3, onnotice: () => {} })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = await serverReachable()

if (!available) {
  console.warn(`[${NAME}] skipped: needs a reachable Postgres and a DATABASE_URL naming a 'test' database`)
}

async function apply(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

async function rejects(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return String((error as { code?: unknown }).code ?? "")
  }
  return "accepted"
}

describe.skipIf(!available)("0301 elevated execution: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("creates the entry table with its checks, adds the device report columns and rolls back", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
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
      await sql`CREATE TABLE "user" ("id" uuid PRIMARY KEY)`
      await sql`CREATE TABLE "agent_registration" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`
      await sql`CREATE TABLE "__migrations" ("name" text PRIMARY KEY)`
      const tenant = randomUUID()
      const user = randomUUID()
      await sql`INSERT INTO "tenant" ("id") VALUES (${tenant})`
      await sql`INSERT INTO "user" ("id") VALUES (${user})`

      await apply(sql, forward)
      await apply(sql, forward)
      await sql`INSERT INTO "__migrations" ("name") VALUES (${NAME})`

      expect(await sql`SELECT count(*)::int AS "count" FROM "elevated_execution_entry"`).toEqual([{ count: 0 }])

      const people = sql.json({ kind: "anyone" })
      const devices = sql.json({ kind: "any" })
      const [row] = await sql`
        INSERT INTO "elevated_execution_entry" ("tenant_id", "people", "devices", "created_by")
        VALUES (${tenant}, ${people}, ${devices}, ${user})
        RETURNING "mode", "enabled", "require_hardware_key", "note", "expires_at"
      `
      expect(row).toEqual({ mode: "refuse", enabled: true, require_hardware_key: false, note: "", expires_at: null })

      expect(
        await rejects(
          () => sql`
            INSERT INTO "elevated_execution_entry" ("tenant_id", "mode", "people", "devices")
            VALUES (${tenant}, 'sometimes', ${people}, ${devices})
          `,
        ),
      ).toBe("23514")
      expect(
        await rejects(
          () => sql`
            INSERT INTO "elevated_execution_entry" ("tenant_id", "people", "devices")
            VALUES (${tenant}, ${sql.json({ kind: "everyone" })}, ${devices})
          `,
        ),
      ).toBe("23514")
      expect(
        await rejects(
          () => sql`
            INSERT INTO "elevated_execution_entry" ("tenant_id", "people", "devices")
            VALUES (${tenant}, ${people}, ${sql.json(["any"])})
          `,
        ),
      ).toBe("23514")
      expect(
        await rejects(
          () => sql`
            INSERT INTO "elevated_execution_entry" ("tenant_id", "people", "devices", "note")
            VALUES (${tenant}, ${people}, ${devices}, ${"x".repeat(501)})
          `,
        ),
      ).toBe("22001")

      const [rls] = await sql`
        SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'elevated_execution_entry'
      `
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      const [policy] = await sql`
        SELECT count(*)::int AS n FROM pg_policies
        WHERE tablename = 'elevated_execution_entry' AND policyname = 'elevated_execution_entry_tenant_isolation'
      `
      expect(policy).toEqual({ n: 1 })
      const foreignTenant = randomUUID()
      await sql`INSERT INTO "tenant" ("id") VALUES (${foreignTenant})`
      await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "elevated_execution_entry" TO "${appRole}"`)
      const asTenant = <T>(tenantId: string, run: (tx: postgres.TransactionSql) => Promise<T>) =>
        sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
          await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
          await tx`SELECT set_config('app.rls_bypass', 'false', true)`
          return run(tx)
        })
      expect(await asTenant(tenant, (tx) => tx`SELECT count(*)::int AS n FROM "elevated_execution_entry"`)).toEqual([
        { n: 1 },
      ])
      expect(
        await asTenant(foreignTenant, (tx) => tx`SELECT count(*)::int AS n FROM "elevated_execution_entry"`),
      ).toEqual([{ n: 0 }])
      expect(
        await asTenant(
          foreignTenant,
          (tx) => tx`UPDATE "elevated_execution_entry" SET "note" = 'foreign' RETURNING "id"`,
        ),
      ).toEqual([])
      expect(
        await asTenant(foreignTenant, (tx) => tx`DELETE FROM "elevated_execution_entry" RETURNING "id"`),
      ).toEqual([])
      expect(
        await rejects(() =>
          asTenant(
            foreignTenant,
            (tx) => tx`
              INSERT INTO "elevated_execution_entry" ("tenant_id", "people", "devices")
              VALUES (${tenant}, ${tx.json({ kind: "anyone" })}, ${tx.json({ kind: "any" })})
            `,
          ),
        ),
      ).toBe("42501")
      expect(await sql`SELECT "note" FROM "elevated_execution_entry"`).toEqual([{ note: "" }])
      await sql.unsafe(`REVOKE ALL ON "elevated_execution_entry" FROM "${appRole}"`)

      await sql`DELETE FROM "user" WHERE "id" = ${user}`
      expect(await sql`SELECT "created_by" FROM "elevated_execution_entry"`).toEqual([{ created_by: null }])

      await sql`INSERT INTO "agent_registration" ("execution_elevated", "execution_kinds") VALUES (true, ${sql.json(["root"])})`
      expect(
        await rejects(() => sql`INSERT INTO "agent_registration" ("execution_kinds") VALUES (${sql.json({ root: true })})`),
      ).toBe("23514")

      await sql`DELETE FROM "tenant" WHERE "id" = ${tenant}`
      expect(await sql`SELECT count(*)::int AS "count" FROM "elevated_execution_entry"`).toEqual([{ count: 0 }])

      await apply(sql, rollback)
      expect(await sql`SELECT to_regclass('public.elevated_execution_entry') AS "table"`).toEqual([{ table: null }])
      const columns = await sql`
        SELECT "column_name" FROM "information_schema"."columns"
        WHERE "table_name" = 'agent_registration' AND "column_name" LIKE 'execution_%'
      `
      expect(columns).toEqual([])
      expect(await sql`SELECT "name" FROM "__migrations"`).toEqual([])
    } finally {
      await sql.end()
    }
  }, 60_000)
})
