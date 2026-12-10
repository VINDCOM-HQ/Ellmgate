import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"
import { legacyControlRules } from "#lib/policy-controls/legacy-expansion.ts"
import { DEFAULT_POLICIES } from "#lib/server/default-policies.ts"

const migrationsDir = join(import.meta.dir, "../../migrations")
const NAME = "0297_policy_controls"
const forward = join(migrationsDir, `${NAME}.sql`)
const rollback = join(migrationsDir, "rollback", `${NAME}.down.sql`)
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_policy_controls_${suffix}`
const appRole = `policy_controls_rls_test_${suffix}`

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

type Rule = Record<string, unknown>

const capability = (id: string, action = "deny"): Rule => ({ permission: `capability:${id}`, pattern: "*", action })
const protect = (pathPattern: string): Rule[] =>
  (["write", "delete"] as const).map((intent) => ({ permission: "*", pattern: "*", intent, pathPattern, action: "deny" }))

const SANDBOX = [
  "file_delete",
  "network_outbound",
  "network_listen",
  "system_admin",
  "privilege_escalation",
  "arbitrary_code",
  "container_exec",
  "destructive_io",
  "disk_write_bulk",
].map((id) => capability(id))
const READ_ONLY = ["file_write", "file_delete", "file_permission", "destructive_io", "disk_write_bulk", "package_install"].map(
  (id) => capability(id),
)
const BLOCK_NETWORK = [capability("network_outbound"), capability("network_listen")]
const CUSTOM = { permission: "bash", pattern: "git push*", action: "ask" }

const SEED_DESTRUCTIVE = [
  { permission: "*", pattern: "*", intent: "delete", recursive: true, action: "deny" },
  capability("git_destructive"),
]
const SEED_ENVIRONMENT = [
  ...protect("*.env"),
  ...protect("*.env.*"),
  { permission: "*", pattern: "*", intent: "read", pathPattern: "*.env", action: "ask" },
]

type Fixture = { readonly name: string; readonly type: string; readonly rules: readonly Rule[] }

const FIXTURES: Record<string, Fixture> = {
  sandboxWithCustom: { name: "Sandbox", type: "tool", rules: [CUSTOM, ...SANDBOX] },
  readOnly: { name: "Read-Only", type: "tool", rules: READ_ONLY },
  editReadOnly: { name: "Edit Read-Only", type: "tool", rules: [capability("file_write"), capability("file_delete")] },
  approval: {
    name: "Approve edits",
    type: "tool",
    rules: [capability("file_write", "ask"), capability("file_delete", "ask")],
  },
  partial: { name: "Partial network", type: "tool", rules: [capability("network_outbound")] },
  network: { name: "Network", type: "tool", rules: [...BLOCK_NETWORK, CUSTOM] },
  sensitive: { name: "Sensitive", type: "tool", rules: [...protect("*.key"), ...protect("*.pem"), CUSTOM] },
  withIntentExtra: {
    name: "Near miss",
    type: "tool",
    rules: [{ ...capability("network_outbound"), intent: "network" }, capability("network_listen")],
  },
  customType: { name: "Custom type", type: "custom", rules: BLOCK_NETWORK },
  seedDestructive: { name: "Block destructive commands", type: "tool_permission", rules: SEED_DESTRUCTIVE },
  seedEnvironment: { name: "Protect environment files", type: "tool_permission", rules: SEED_ENVIRONMENT },
  editedSeed: {
    name: "Block destructive commands",
    type: "tool_permission",
    rules: [...SEED_DESTRUCTIVE, CUSTOM],
  },
}

async function insertFixtures(sql: postgres.Sql, tenantId: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {}
  for (const [key, fixture] of Object.entries(FIXTURES)) {
    const id = randomUUID()
    ids[key] = id
    await sql`
      INSERT INTO "policy" ("id", "tenant_id", "name", "type", "rules")
      VALUES (${id}, ${tenantId}, ${fixture.name}, ${fixture.type}, ${sql.json(fixture.rules as postgres.JSONValue)})
    `
  }
  return ids
}

async function stored(sql: postgres.Sql, id: string): Promise<{ rules: Rule[]; controls: Rule[] }> {
  const [row] = await sql`SELECT "rules", "controls" FROM "policy" WHERE "id" = ${id}`
  return { rules: row?.rules as Rule[], controls: row?.controls as Rule[] }
}

async function rulesOnly(sql: postgres.Sql, id: string): Promise<Rule[]> {
  const [row] = await sql`SELECT "rules" FROM "policy" WHERE "id" = ${id}`
  return row?.rules as Rule[]
}

const canonical = (rule: Rule) => JSON.stringify(Object.fromEntries(Object.entries(rule).sort(([a], [b]) => a.localeCompare(b))))
const sortedRules = (rules: readonly Rule[]) => [...rules].map(canonical).sort()

describe.skipIf(!available)("0297 policy controls: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("converts preset expansions to controls, keeps partial matches as rules and rolls back", async () => {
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
          "role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "user_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
          "priority" integer NOT NULL DEFAULT 0,
          "enabled" boolean NOT NULL DEFAULT true
        )
      `
      await sql`CREATE TABLE "__migrations" ("name" text PRIMARY KEY)`
      const tenantId = randomUUID()
      const otherTenant = randomUUID()
      await sql`INSERT INTO "tenant" ("id") VALUES (${tenantId}), (${otherTenant})`
      const ids = await insertFixtures(sql, tenantId)

      await apply(sql, forward)
      await apply(sql, forward)
      await sql`INSERT INTO "__migrations" ("name") VALUES (${NAME})`

      expect(await stored(sql, ids.sandboxWithCustom ?? "")).toEqual({
        rules: [CUSTOM],
        controls: [{ id: "maximum_restriction", version: 1, params: {} }],
      })
      expect(await stored(sql, ids.readOnly ?? "")).toEqual({
        rules: [],
        controls: [{ id: "read_only", version: 2, params: {} }],
      })
      expect(await stored(sql, ids.editReadOnly ?? "")).toEqual({
        rules: [],
        controls: [{ id: "read_only", version: 2, params: {} }],
      })
      expect(await stored(sql, ids.approval ?? "")).toEqual({
        rules: [],
        controls: [{ id: "approve_edits", version: 1, params: {} }],
      })
      expect(await stored(sql, ids.partial ?? "")).toEqual({ rules: [capability("network_outbound")], controls: [] })
      expect(await stored(sql, ids.network ?? "")).toEqual({
        rules: [CUSTOM],
        controls: [{ id: "block_network", version: 1, params: {} }],
      })
      expect(await stored(sql, ids.sensitive ?? "")).toEqual({
        rules: [CUSTOM],
        controls: [{ id: "protect_sensitive_files", version: 1, params: { groups: ["key", "pem"] } }],
      })
      expect((await stored(sql, ids.withIntentExtra ?? "")).controls).toEqual([])
      expect(await stored(sql, ids.customType ?? "")).toEqual({ rules: BLOCK_NETWORK, controls: [] })
      expect(await stored(sql, ids.editedSeed ?? "")).toEqual({ rules: [...SEED_DESTRUCTIVE, CUSTOM], controls: [] })

      const seededDestructive = DEFAULT_POLICIES.find((policy) => policy.name === "Block destructive commands")
      const seededEnvironment = DEFAULT_POLICIES.find((policy) => policy.name === "Protect environment files")
      expect(await stored(sql, ids.seedDestructive ?? "")).toEqual({
        rules: [...(seededDestructive?.rules ?? [])],
        controls: [...(seededDestructive?.controls ?? [])],
      })
      expect(await stored(sql, ids.seedEnvironment ?? "")).toEqual({
        rules: [...(seededEnvironment?.rules ?? [])],
        controls: [...(seededEnvironment?.controls ?? [])],
      })

      const [onBlock] = await sql`SELECT DISTINCT "on_block" FROM "policy"`
      expect(onBlock).toEqual({ on_block: "inherit" })
      const badOnBlock = await sql`UPDATE "policy" SET "on_block" = 'stop' WHERE "id" = ${ids.readOnly ?? ""}`.catch(
        (error: { code?: string }) => error.code,
      )
      expect(badOnBlock).toBe("23514")

      await sql`INSERT INTO "policy_block_settings" ("tenant_id") VALUES (${tenantId})`
      const [defaults] = await sql`
        SELECT "default_mode", "allow_policy_override", "per_turn_limit", "per_session_limit" FROM "policy_block_settings"
      `
      expect(defaults).toEqual({
        default_mode: "end_turn",
        allow_policy_override: false,
        per_turn_limit: 2,
        per_session_limit: 5,
      })
      for (const values of [
        { default_mode: "stop", per_turn_limit: 2, per_session_limit: 5 },
        { default_mode: "continue", per_turn_limit: 0, per_session_limit: 5 },
        { default_mode: "continue", per_turn_limit: 2, per_session_limit: 11 },
      ]) {
        const code = await sql`
          UPDATE "policy_block_settings" SET ${sql(values)} WHERE "tenant_id" = ${tenantId}
        `.catch((error: { code?: string }) => error.code)
        expect(code).toBe("23514")
      }
      const [rls] = await sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'policy_block_settings'`
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      await sql.unsafe(`GRANT SELECT ON "policy_block_settings" TO "${appRole}"`)
      const foreign = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        await tx`SELECT set_config('app.tenant_id', ${otherTenant}, true)`
        return tx`SELECT "tenant_id" FROM "policy_block_settings"`
      })
      expect(foreign).toEqual([])

      const addedId = randomUUID()
      const everyControl = [
        { id: "no_shell", version: 1, params: {} },
        { id: "no_delete", version: 1, params: {} },
        { id: "no_package_install", version: 1, params: {} },
        { id: "no_code_execution", version: 1, params: {} },
        { id: "no_system_admin", version: 1, params: {} },
        { id: "no_containers", version: 1, params: {} },
        { id: "protect_sensitive_files", version: 1, params: { groups: ["sql", "lock"] } },
      ]
      await sql`
        INSERT INTO "policy" ("id", "tenant_id", "name", "type", "rules", "controls")
        VALUES (${addedId}, ${tenantId}, 'Added after upgrade', 'tool', ${sql.json([CUSTOM])},
          ${sql.json(everyControl)})
      `

      await apply(sql, rollback)

      const restoredSandbox = sortedRules(await rulesOnly(sql, ids.sandboxWithCustom ?? ""))
      expect(restoredSandbox).toEqual(
        sortedRules([CUSTOM, ...legacyControlRules({ id: "maximum_restriction", params: {} })]),
      )
      for (const rule of sortedRules([CUSTOM, ...SANDBOX])) expect(restoredSandbox).toContain(rule)
      expect(sortedRules(await rulesOnly(sql, ids.readOnly ?? ""))).toEqual(sortedRules(READ_ONLY))
      expect(sortedRules(await rulesOnly(sql, ids.network ?? ""))).toEqual(sortedRules([...BLOCK_NETWORK, CUSTOM]))
      expect(sortedRules(await rulesOnly(sql, ids.sensitive ?? ""))).toEqual(
        sortedRules([...protect("*.key"), ...protect("*.pem"), CUSTOM]),
      )
      expect(await rulesOnly(sql, ids.seedDestructive ?? "")).toEqual(SEED_DESTRUCTIVE)
      expect(await rulesOnly(sql, ids.seedEnvironment ?? "")).toEqual(SEED_ENVIRONMENT)
      expect(await rulesOnly(sql, ids.partial ?? "")).toEqual([capability("network_outbound")])
      expect(sortedRules(await rulesOnly(sql, addedId))).toEqual(
        [...new Set(sortedRules([CUSTOM, ...everyControl.flatMap((control) => legacyControlRules(control))]))],
      )

      const columns = await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'policy' AND column_name IN ('controls', 'on_block')
      `
      expect(columns).toEqual([])
      const [table] = await sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = 'policy_block_settings'`
      expect(table).toEqual({ tables: 0 })
      const [recorded] = await sql`SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = ${NAME}`
      expect(recorded).toEqual({ rows: 0 })

      await apply(sql, forward)
      expect((await stored(sql, ids.readOnly ?? "")).controls).toEqual([{ id: "read_only", version: 2, params: {} }])
    } finally {
      await sql.end()
    }
  }, 120_000)
})
