import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import {
  adoptDeploymentTenant,
  applyFile,
  assertThrowawayDatabase,
  boot,
  releaseDeploymentTenant,
  type DeploymentTenant,
} from "./gateway-request-log-pg-fixture"
import type { Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.ASSURANCE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0287_agent_session_assurance_per_issuer"
const MIGRATION_PATH = join(APP_ROOT, "migrations", `${MIGRATION}.sql`)
const ROLLBACK_PATH = join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`)
const LATER_ROLLBACKS = readdirSync(join(APP_ROOT, "migrations"))
  .filter((file) => file.endsWith(".sql") && file > `${MIGRATION}.sql`)
  .map((file) => join(APP_ROOT, "migrations", "rollback", file.replace(/\.sql$/, ".down.sql")))
  .sort()
  .reverse()
const MARKER = "migration-0287-suite"

async function columns(sql: Sql): Promise<string[]> {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tenant' AND column_name LIKE 'agent_session_assurance%'
    ORDER BY column_name
  `
  return rows.map((row) => String(row.column_name))
}

async function rolledBack(sql: Sql): Promise<void> {
  for (const rollback of LATER_ROLLBACKS) await applyFile(sql, rollback)
  await applyFile(sql, ROLLBACK_PATH)
}

async function reapplied(sql: Sql): Promise<void> {
  await applyFile(sql, MIGRATION_PATH)
  await boot(sql, APP_ROOT)
}

describe.skipIf(!TEST_URL)("migration 0287 agent session assurance per issuer (throwaway Postgres)", () => {
  let sql: Sql
  let tenant: DeploymentTenant

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await boot(sql, APP_ROOT)
    tenant = await adoptDeploymentTenant(sql)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!sql) return
    await boot(sql, APP_ROOT)
    if (tenant) await releaseDeploymentTenant(sql, tenant, MARKER)
    await sql.end()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  it("replaces the single tenant level with a map per issuer and the issuer a pin was set for", async () => {
    expect(await columns(sql)).toEqual([
      "agent_session_assurance_issuers",
      "agent_session_assurance_pinned",
      "agent_session_assurance_pinned_issuer",
    ])
  })

  it("moves the old tenant level to the local issuer entry only, keeps the pin, and rolls back", async () => {
    await rolledBack(sql)
    expect(await columns(sql)).toContain("agent_session_assurance")
    await sql`
      UPDATE "tenant"
      SET "agent_session_assurance" = 'idp_auth_time',
          "agent_session_assurance_pinned" = true,
          "agent_session_assurance_pending" = ${sql.json({ subjects: ["x"], firstAt: 1 })}
      WHERE "id" = ${tenant.id}
    `
    await reapplied(sql)
    const [row] = await sql`
      SELECT "agent_session_assurance_issuers" AS issuers,
             "agent_session_assurance_pinned" AS pinned,
             "agent_session_assurance_pinned_issuer" AS pinned_issuer
      FROM "tenant" WHERE "id" = ${tenant.id}
    `
    const issuers = row?.issuers as Record<string, { level: string; pending: unknown; observedAt: number }>
    expect(Object.keys(issuers)).toEqual(["local"])
    expect(issuers.local?.level).toBe("idp_auth_time")
    expect(issuers.local?.pending).toBeNull()
    expect(typeof issuers.local?.observedAt).toBe("number")
    expect(row?.pinned).toBe(true)
    expect(row?.pinned_issuer).toBeNull()

    await rolledBack(sql)
    const [restored] = await sql`
      SELECT "agent_session_assurance" AS level FROM "tenant" WHERE "id" = ${tenant.id}
    `
    expect(restored?.level).toBe("idp_auth_time")
    await reapplied(sql)
    await sql`
      UPDATE "tenant"
      SET "agent_session_assurance_issuers" = '{}'::jsonb, "agent_session_assurance_pinned" = false
      WHERE "id" = ${tenant.id}
    `
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  it("refuses a map that is not an object and an empty pinned issuer", async () => {
    const refused = async (run: () => Promise<unknown>) => {
      try {
        await run()
        return false
      } catch (error) {
        return (error as { code?: string }).code === "23514"
      }
    }
    expect(
      await refused(() => sql`UPDATE "tenant" SET "agent_session_assurance_issuers" = '[]'::jsonb WHERE "id" = ${tenant.id}`),
    ).toBe(true)
    expect(
      await refused(() => sql`UPDATE "tenant" SET "agent_session_assurance_pinned_issuer" = '' WHERE "id" = ${tenant.id}`),
    ).toBe(true)
  })
})
