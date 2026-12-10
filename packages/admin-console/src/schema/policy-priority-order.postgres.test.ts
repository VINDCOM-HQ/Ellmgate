import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const migrationsDir = join(import.meta.dir, "../../migrations")
const NAME = "0298_policy_priority_order"
const forward = join(migrationsDir, `${NAME}.sql`)
const rollback = join(migrationsDir, "rollback", `${NAME}.down.sql`)
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_policy_priority_${suffix}`
const appRole = `policy_priority_rls_test_${suffix}`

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

const rule = (action: string) => [{ permission: "bash", pattern: "*", action }]

async function failureCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run()
    return undefined
  } catch (error) {
    return (error as { code?: string }).code
  }
}

describe.skipIf(!available)("0298 unique policy priority: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("renumbers ties in the order they applied, enforces unique priority, defers for swaps and rolls back", async () => {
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
      await sql`
        CREATE TABLE "policy" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
          "name" varchar(255) NOT NULL,
          "type" varchar(64) NOT NULL,
          "rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "controls" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "user_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "priority" integer NOT NULL DEFAULT 0,
          "created_at" timestamptz NOT NULL DEFAULT now()
        )
      `
      await sql`CREATE TABLE "__migrations" ("name" text PRIMARY KEY)`
      const tenant = randomUUID()
      const other = randomUUID()
      await sql`INSERT INTO "tenant" ("id") VALUES (${tenant}), (${other})`
      const ids = {
        globalAllow: randomUUID(),
        roleDeny: randomUUID(),
        globalDeny: randomUUID(),
        pushed: randomUUID(),
        apart: randomUUID(),
        filter: randomUUID(),
        otherTenant: randomUUID(),
      }
      const insert = (id: string, tenantId: string, name: string, type: string, priority: number, rules: unknown, roles: string[], at: string) =>
        sql`
          INSERT INTO "policy" ("id", "tenant_id", "name", "type", "priority", "rules", "role_ids", "created_at")
          VALUES (${id}, ${tenantId}, ${name}, ${type}, ${priority}, ${sql.json(rules as postgres.JSONValue)}, ${sql.json(roles)}, ${at})
        `
      await insert(ids.globalAllow, tenant, "Global allow", "tool", 0, rule("allow"), [], "2026-01-02T00:00:00Z")
      await insert(ids.roleDeny, tenant, "Role deny", "tool", 0, rule("deny"), [randomUUID()], "2026-01-01T00:00:00Z")
      await insert(ids.globalDeny, tenant, "Global deny", "tool_permission", 0, rule("deny"), [], "2026-01-03T00:00:00Z")
      await insert(ids.pushed, tenant, "Pushed", "file", 1, rule("ask"), [], "2026-01-01T00:00:00Z")
      await insert(ids.apart, tenant, "Apart", "tool", 5, rule("deny"), [], "2026-01-01T00:00:00Z")
      await insert(ids.filter, tenant, "Filter", "content_filter", 0, [{ pattern: "x" }], [], "2026-01-01T00:00:00Z")
      await insert(ids.otherTenant, other, "Other", "tool", 0, rule("deny"), [], "2026-01-01T00:00:00Z")

      await apply(sql, forward)
      await apply(sql, forward)
      await sql`INSERT INTO "__migrations" ("name") VALUES (${NAME})`

      const priorities = async () =>
        Object.fromEntries(
          (await sql`SELECT "id", "priority" FROM "policy"`).map((row) => [String(row.id), Number(row.priority)]),
        )
      expect(await priorities()).toEqual({
        [ids.globalAllow]: 0,
        [ids.globalDeny]: 1,
        [ids.roleDeny]: 2,
        [ids.pushed]: 3,
        [ids.apart]: 5,
        [ids.filter]: 0,
        [ids.otherTenant]: 0,
      })
      const recorded = await sql`
        SELECT "policy_id", "from_priority", "to_priority", "audited_at" FROM "policy_priority_renumbering"
        ORDER BY "to_priority"
      `
      expect(recorded.map((row) => [row.policy_id, row.from_priority, row.to_priority, row.audited_at])).toEqual([
        [ids.globalDeny, 0, 1, null],
        [ids.roleDeny, 0, 2, null],
        [ids.pushed, 1, 3, null],
      ])

      const [rls] = await sql`
        SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'policy_priority_renumbering'
      `
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      const [isolation] = await sql`
        SELECT count(*)::int AS n FROM pg_policies
        WHERE tablename = 'policy_priority_renumbering' AND policyname = 'policy_priority_renumbering_tenant_isolation'
      `
      expect(isolation).toEqual({ n: 1 })
      await sql.unsafe(`GRANT SELECT, INSERT, UPDATE ON "policy_priority_renumbering" TO "${appRole}"`)
      const asScope = <T>(scope: { tenantId?: string; bypass?: boolean }, run: (tx: postgres.TransactionSql) => Promise<T>) =>
        sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
          await tx`SELECT set_config('app.tenant_id', ${scope.tenantId ?? ""}, true)`
          await tx`SELECT set_config('app.rls_bypass', ${scope.bypass ? "true" : "false"}, true)`
          return run(tx)
        })
      const countRows = (tx: postgres.TransactionSql) =>
        tx`SELECT count(*)::int AS n FROM "policy_priority_renumbering"`
      expect(await asScope({ tenantId: tenant }, countRows)).toEqual([{ n: 3 }])
      expect(await asScope({ tenantId: other }, countRows)).toEqual([{ n: 0 }])
      expect(await asScope({}, countRows)).toEqual([{ n: 0 }])
      expect(await asScope({ bypass: true }, countRows)).toEqual([{ n: 3 }])
      expect(
        await asScope(
          { tenantId: other },
          (tx) => tx`UPDATE "policy_priority_renumbering" SET "audited_at" = now() RETURNING "id"`,
        ),
      ).toEqual([])
      expect(
        await failureCode(() =>
          asScope(
            { tenantId: other },
            (tx) => tx`
              INSERT INTO "policy_priority_renumbering" ("tenant_id", "policy_id", "from_priority", "to_priority")
              VALUES (${tenant}, ${ids.apart}, 5, 6)
            `,
          ),
        ),
      ).toBe("42501")
      await sql.unsafe(`REVOKE ALL ON "policy_priority_renumbering" FROM "${appRole}"`)

      expect(
        await failureCode(() => insert(randomUUID(), tenant, "Taken", "tool", 5, rule("allow"), [], "2026-02-01T00:00:00Z")),
      ).toBe("23P01")
      expect(
        await failureCode(() => sql`UPDATE "policy" SET "priority" = 0 WHERE "id" = ${ids.pushed}`),
      ).toBe("23P01")
      expect(
        await failureCode(() => insert(randomUUID(), tenant, "Filter 2", "content_filter", 0, [], [], "2026-02-01T00:00:00Z")),
      ).toBeUndefined()
      expect(
        await failureCode(() => insert(randomUUID(), other, "Other 5", "tool", 5, rule("allow"), [], "2026-02-01T00:00:00Z")),
      ).toBeUndefined()

      expect(
        await failureCode(() =>
          sql.begin(async (tx) => {
            await tx`UPDATE "policy" SET "priority" = 1 WHERE "id" = ${ids.globalAllow}`
            await tx`UPDATE "policy" SET "priority" = 0 WHERE "id" = ${ids.globalDeny}`
          }),
        ),
      ).toBe("23P01")

      await apply(sql, rollback)
      const restored = await priorities()
      expect([restored[ids.globalDeny], restored[ids.roleDeny], restored[ids.pushed]]).toEqual([0, 0, 1])
      const [table] = await sql`SELECT to_regclass('"policy_priority_renumbering"')::text AS name`
      expect(table).toEqual({ name: null })
      const [constraint] = await sql`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'policy_priority_unique'`
      expect(constraint).toEqual({ n: 0 })
      const [tracked] = await sql`SELECT count(*)::int AS n FROM "__migrations" WHERE "name" = ${NAME}`
      expect(tracked).toEqual({ n: 0 })

      await apply(sql, forward)
      await sql.begin(async (tx) => {
        await tx`SET CONSTRAINTS "policy_priority_unique" DEFERRED`
        await tx`UPDATE "policy" SET "priority" = 1 WHERE "id" = ${ids.globalAllow}`
        await tx`UPDATE "policy" SET "priority" = 0 WHERE "id" = ${ids.globalDeny}`
      })
      const swapped = await priorities()
      expect([swapped[ids.globalAllow], swapped[ids.globalDeny]]).toEqual([1, 0])
    } finally {
      await sql.end()
    }
  }, 120_000)
})
