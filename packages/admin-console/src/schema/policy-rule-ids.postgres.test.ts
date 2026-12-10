import { afterAll, describe, expect, test } from "bun:test"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const migrationsDir = join(import.meta.dir, "../../migrations")
const NAME = "0299_policy_rule_ids"
const forward = join(migrationsDir, `${NAME}.sql`)
const rollback = join(migrationsDir, "rollback", `${NAME}.down.sql`)
const scratchDatabase = `admin_console_test_policy_rule_ids_${randomBytes(6).toString("hex")}`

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

function expectedId(policyId: string, position: number): string {
  const digest = createHash("md5").update(`ellmgate-policy-rule:${policyId}:${position}`).digest("hex")
  const variant = "89ab"[Number.parseInt(digest.slice(16, 17), 16) % 4] ?? "8"
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

type Stored = { readonly rules: Record<string, unknown>[]; readonly updatedAt: string }

describe.skipIf(!available)("0299 policy rule ids: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("gives every permission rule a stable id, keeps valid ones, repairs repeats and rolls back", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await admin.end()
    }
    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
      await sql`
        CREATE TABLE "policy" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
          "name" varchar(255) NOT NULL,
          "type" varchar(64) NOT NULL,
          "rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "updated_at" timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z'
        )
      `
      await sql`CREATE TABLE "__migrations" ("name" text PRIMARY KEY)`
      const tenant = randomUUID()
      const other = randomUUID()
      await sql`INSERT INTO "tenant" ("id") VALUES (${tenant}), (${other})`
      const ids = {
        plain: "10000000-0000-4000-8000-000000000001",
        kept: "10000000-0000-4000-8000-000000000002",
        repeated: "10000000-0000-4000-8000-000000000003",
        filter: "10000000-0000-4000-8000-000000000004",
        attachment: "10000000-0000-4000-8000-000000000005",
        empty: "10000000-0000-4000-8000-000000000006",
        otherTenant: "10000000-0000-4000-8000-000000000007",
      }
      const existing = "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01"
      const bash = (action: string, extra: Record<string, unknown> = {}) => ({ permission: "bash", pattern: "*", action, ...extra })
      const insert = (id: string, tenantId: string, type: string, rules: unknown) =>
        sql`
          INSERT INTO "policy" ("id", "tenant_id", "name", "type", "rules")
          VALUES (${id}, ${tenantId}, ${id}, ${type}, ${sql.json(rules as postgres.JSONValue)})
        `
      await insert(ids.plain, tenant, "tool", [bash("deny"), bash("deny"), { permission: "*", pattern: "*", intent: "delete", action: "deny" }])
      await insert(ids.kept, tenant, "tool_permission", [bash("allow", { ruleId: existing }), bash("ask", { ruleId: "not valid" }), "stray"])
      await insert(ids.repeated, tenant, "custom", [bash("ask", { ruleId: existing })])
      await insert(ids.filter, tenant, "content_filter", [{ pattern: "secret" }])
      await insert(ids.attachment, tenant, "attachment", [{ allowAttachments: false }])
      await insert(ids.empty, tenant, "file", [])
      await insert(ids.otherTenant, other, "tool", [bash("deny", { ruleId: existing })])

      const read = async (): Promise<Record<string, Stored>> =>
        Object.fromEntries(
          (await sql`SELECT "id", "rules", "updated_at" FROM "policy"`).map((row) => [
            String(row.id),
            { rules: row.rules as Record<string, unknown>[], updatedAt: new Date(row.updated_at).toISOString() },
          ]),
        )
      const before = await read()

      await apply(sql, forward)
      await sql`INSERT INTO "__migrations" ("name") VALUES (${NAME})`
      const migrated = await read()

      expect(migrated[ids.plain]?.rules.map((rule) => rule.ruleId)).toEqual([
        expectedId(ids.plain, 1),
        expectedId(ids.plain, 2),
        expectedId(ids.plain, 3),
      ])
      expect(migrated[ids.plain]?.rules.map(({ ruleId: _ruleId, ...rule }) => rule)).toEqual(before[ids.plain]?.rules ?? [])
      expect(migrated[ids.kept]?.rules).toEqual([
        bash("allow", { ruleId: existing }),
        bash("ask", { ruleId: expectedId(ids.kept, 2) }),
        "stray",
      ])
      expect(migrated[ids.repeated]?.rules).toEqual([bash("ask", { ruleId: expectedId(ids.repeated, 1) })])
      expect(migrated[ids.otherTenant]?.rules).toEqual([bash("deny", { ruleId: existing })])
      for (const untouched of [ids.filter, ids.attachment, ids.empty]) {
        expect(migrated[untouched]).toEqual(before[untouched])
      }
      for (const changed of [ids.plain, ids.kept, ids.repeated]) {
        expect(migrated[changed]?.updatedAt).not.toBe(before[changed]?.updatedAt)
      }
      expect(migrated[ids.otherTenant]?.updatedAt).toBe(before[ids.otherTenant]?.updatedAt)

      const tenantIds = [ids.plain, ids.kept, ids.repeated].flatMap((id) =>
        (migrated[id]?.rules ?? []).flatMap((rule) => (typeof rule === "object" && rule !== null ? [rule.ruleId] : [])),
      )
      expect(new Set(tenantIds).size).toBe(tenantIds.length)
      expect(tenantIds.every((ruleId) => PolicyRuleId.isRuleId(ruleId))).toBe(true)

      await apply(sql, forward)
      expect(await read()).toEqual(migrated)

      await apply(sql, rollback)
      const restored = await read()
      for (const id of Object.values(ids)) {
        const rules = restored[id]?.rules ?? []
        expect(rules.some((rule) => typeof rule === "object" && rule !== null && "ruleId" in rule)).toBe(false)
      }
      expect(restored[ids.plain]?.rules).toEqual(before[ids.plain]?.rules ?? [])
      const [tracked] = await sql`SELECT count(*)::int AS n FROM "__migrations" WHERE "name" = ${NAME}`
      expect(tracked).toEqual({ n: 0 })

      await apply(sql, forward)
      const again = await read()
      expect(again[ids.plain]?.rules).toEqual(migrated[ids.plain]?.rules ?? [])
      expect(again[ids.kept]?.rules.map((rule) => (typeof rule === "object" ? rule.ruleId : rule))).toEqual([
        expectedId(ids.kept, 1),
        expectedId(ids.kept, 2),
        "stray",
      ])
    } finally {
      await sql.end()
    }
  }, 120_000)
})
