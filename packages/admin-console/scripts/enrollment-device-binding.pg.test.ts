import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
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

const TEST_URL = process.env.ENROLLMENT_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0215_enrollment_device_binding"
const ROLLBACK_PATH = join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`)
const LATER_MIGRATIONS = readdirSync(join(APP_ROOT, "migrations"))
  .filter((file) => file.endsWith(".sql") && file > `${MIGRATION}.sql`)
  .map((file) => file.replace(/\.sql$/, ""))
  .sort()
const LATER_ROLLBACKS = [...LATER_MIGRATIONS]
  .reverse()
  .map((name) => join(APP_ROOT, "migrations", "rollback", `${name}.down.sql`))
const MARKER = "migration-0215-suite"
const CREATOR = "00000000-0000-0000-0000-000000000000"
const CONSTRAINTS = [
  "enrollment_token_class_check",
  "enrollment_token_bulk_limits_check",
  "enrollment_activation_status_check",
  "enrollment_activation_revoked_by_user_id_fk",
  "enrollment_token_revoked_by_user_id_fk",
  "agent_registration_enrollment_activation_id_fk",
] as const

async function columns(sql: Sql, table: string): Promise<string[]> {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} ORDER BY column_name
  `
  return rows.map((row) => String(row.column_name))
}

async function constraintNames(sql: Sql): Promise<string[]> {
  const rows = await sql`SELECT conname FROM pg_constraint WHERE conname IN ${sql([...CONSTRAINTS])} ORDER BY conname`
  return rows.map((row) => String(row.conname))
}

async function snapshot(sql: Sql, tenantId: string) {
  const tokens = await sql`
    SELECT * FROM "enrollment_token" WHERE "tenant_id" = ${tenantId} AND "label" LIKE ${MARKER + "%"} ORDER BY "label"
  `
  const activations = await sql`
    SELECT a.* FROM "enrollment_activation" a JOIN "enrollment_token" t ON t."id" = a."token_id"
    WHERE t."tenant_id" = ${tenantId} AND t."label" LIKE ${MARKER + "%"} ORDER BY a."created_at"
  `
  return { tokens, activations }
}

async function cleanup(sql: Sql, tenantId: string): Promise<void> {
  await sql`DELETE FROM "enrollment_token" WHERE "tenant_id" = ${tenantId} AND "label" LIKE ${MARKER + "%"}`
}

async function insertCurrentToken(sql: Sql, tenantId: string, label: string, tokenClass: string) {
  const id = randomUUID()
  const bulk = tokenClass === "bulk"
  const expires = new Date(Date.now() + (bulk ? 3_600_000 : 600_000))
  await sql`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "expires_at",
      "hourly_cap", "created_by"
    ) VALUES (
      ${id}, ${tenantId}, ${tokenClass}, 'ek2:sealed', ${label}, ${bulk ? 10 : 1}, ${expires},
      ${bulk ? 5 : null}, ${CREATOR}
    )
  `
  return id
}

async function rejected(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return false
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === "23514" || code === "23505" || code === "23502") return true
    throw error
  }
}

describe.skipIf(!TEST_URL)("migration 0215 enrolment device binding (throwaway Postgres)", () => {
  let sql: Sql
  let tenant: DeploymentTenant

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await boot(sql, APP_ROOT)
    tenant = await adoptDeploymentTenant(sql)
    await cleanup(sql, tenant.id)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!sql) return
    await boot(sql, APP_ROOT)
    if (tenant) {
      await cleanup(sql, tenant.id)
      await releaseDeploymentTenant(sql, tenant, MARKER)
    }
    await sql.end()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  it("stores no recoverable token and adds the device binding columns", async () => {
    const token = await columns(sql, "enrollment_token")
    expect(token).not.toContain("token_enc")
    expect(token).not.toContain("token_hash")
    for (const column of ["token_class", "enrollment_key_enc", "hourly_cap", "usage_alerted_at", "revoked_at"]) {
      expect(token).toContain(column)
    }
    const activation = await columns(sql, "enrollment_activation")
    for (const column of [
      "status",
      "device_key_pub",
      "device_key_thumbprint",
      "revoked_at",
      "revoked_by",
      "unenrolled_at",
      "last_heartbeat_at",
    ]) {
      expect(activation).toContain(column)
    }
    expect(await columns(sql, "agent_registration")).toContain("enrollment_activation_id")
    expect(await constraintNames(sql)).toEqual([...CONSTRAINTS].sort())
  })

  it("enforces token classes, bulk limits, activation status and unique device keys", async () => {
    const link = await insertCurrentToken(sql, tenant.id, `${MARKER}-link`, "link")
    expect(await rejected(() => insertCurrentToken(sql, tenant.id, `${MARKER}-bad`, "unlimited"))).toBe(true)
    expect(
      await rejected(
        () => sql`
          INSERT INTO "enrollment_token" ("tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "created_by")
          VALUES (${tenant.id}, 'bulk', 'ek2:sealed', ${`${MARKER}-nolimits`}, 10, ${CREATOR})
        `,
      ),
    ).toBe(true)
    const insertActivation = (status: string, thumbprint: string) => sql`
      INSERT INTO "enrollment_activation" ("tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint")
      VALUES (${tenant.id}, ${link}, ${status}, ${"A".repeat(43)}, ${thumbprint})
    `
    expect(await rejected(() => insertActivation("active", "T".repeat(43)))).toBe(false)
    expect(await rejected(() => insertActivation("active", "T".repeat(43)))).toBe(true)
    expect(await rejected(() => insertActivation("suspended", "U".repeat(43)))).toBe(true)
    await cleanup(sql, tenant.id)
  })

  it(
    "is a no-op on a second boot",
    async () => {
      await insertCurrentToken(sql, tenant.id, `${MARKER}-reboot`, "bulk")
      const before = await snapshot(sql, tenant.id)
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect((await boot(sql, APP_ROOT)).pendingApplied).toEqual([])
      }
      expect(await snapshot(sql, tenant.id)).toEqual(before)
      await cleanup(sql, tenant.id)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "upgrades a database at 0214 and removes legacy tokens and activations without a device key",
    async () => {
      for (const later of LATER_ROLLBACKS) await applyFile(sql, later)
      await applyFile(sql, ROLLBACK_PATH)
      expect(await columns(sql, "enrollment_token")).toContain("token_enc")
      const legacyId = randomUUID()
      await sql`
      INSERT INTO "enrollment_token" ("id", "tenant_id", "token_hash", "token_enc", "label", "created_by")
      VALUES (${legacyId}, ${tenant.id}, ${"f".repeat(64)}, 'ek2:legacy-plaintext-copy', ${`${MARKER}-legacy`}, ${CREATOR})
    `
      await sql`
      INSERT INTO "enrollment_activation" ("tenant_id", "token_id", "hostname", "platform", "arch", "ip_address")
      VALUES (${tenant.id}, ${legacyId}, 'old-host', 'linux', 'x64', '203.0.113.9')
    `

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual([MIGRATION, ...LATER_MIGRATIONS])
      expect(await columns(sql, "enrollment_token")).not.toContain("token_enc")
      expect(await snapshot(sql, tenant.id)).toEqual({ tokens: [], activations: [] })
      expect(await sql`SELECT 1 FROM "enrollment_token" WHERE "id" = ${legacyId}`).toHaveLength(0)

      await boot(sql, APP_ROOT)
      expect(await snapshot(sql, tenant.id)).toEqual({ tokens: [], activations: [] })
      await cleanup(sql, tenant.id)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "rolls back to the 0214 shape and re-applies on the next boot",
    async () => {
      await applyFile(sql, ROLLBACK_PATH)
      expect(await columns(sql, "enrollment_token")).toContain("token_enc")
      expect(await columns(sql, "agent_registration")).not.toContain("enrollment_activation_id")
      const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
      expect(tracked.length).toBe(0)

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual([MIGRATION])
      expect(await columns(sql, "enrollment_token")).not.toContain("token_enc")
      expect(await constraintNames(sql)).toEqual([...CONSTRAINTS].sort())
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
