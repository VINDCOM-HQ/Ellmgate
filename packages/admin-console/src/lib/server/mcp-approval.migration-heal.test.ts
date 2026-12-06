import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const MIGRATION = "0178_mcp_server_presence_is_approval"
const SCRATCH_DB = `admin_console_test_mcpheal_${randomBytes(6).toString("hex")}`

const TENANT_ID = "5a11c0de-0000-4000-8000-0000000009a1"
const STRANDED_ENABLED = "5a11c0de-0000-4000-8000-0000000009a2"
const STRANDED_DISABLED = "5a11c0de-0000-4000-8000-0000000009a3"
const ARCHIVED = "5a11c0de-0000-4000-8000-0000000009a4"
const STRANDED_PENDING = "5a11c0de-0000-4000-8000-0000000009a5"

function baseDatabaseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function isDedicatedTestDatabase(): boolean {
  const parsed = baseDatabaseUrl()
  if (!parsed) return false
  return /test/i.test(parsed.pathname.replace(/^\//, ""))
}

function urlForDatabase(name: string): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${name}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin`SELECT 1`
      return true
    } finally {
      await admin.end()
    }
  } catch {
    return false
  }
}

const migrationsDir = join(process.cwd(), "migrations")
const rollbackPath = join(migrationsDir, "rollback", `${MIGRATION}.down.sql`)
const available = isDedicatedTestDatabase() && existsSync(rollbackPath) && (await serverReachable())

if (!available) {
  console.warn(
    `[${MIGRATION}] skipped — needs a reachable Postgres, a DATABASE_URL naming a 'test' database, and cwd = packages/admin-console`,
  )
}

function statementsOf(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

async function runRollback(sql: postgres.Sql): Promise<void> {
  for (const statement of statementsOf(rollbackPath)) await sql.unsafe(statement)
}

async function approvalStates(sql: postgres.Sql): Promise<Record<string, string>> {
  const rows = await sql`SELECT "id"::text AS id, "approval_state" FROM "mcp_server" ORDER BY "id"`
  return Object.fromEntries(rows.map((row) => [row.id as string, row.approval_state as string]))
}

async function columnDefault(sql: postgres.Sql): Promise<string | null> {
  const [row] = await sql`
    SELECT column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'mcp_server' AND column_name = 'approval_state'
  `
  return (row?.column_default as string | null) ?? null
}

async function checkAllows(sql: postgres.Sql, state: string): Promise<boolean> {
  try {
    await sql.unsafe(`UPDATE "mcp_server" SET "approval_state" = '${state}' WHERE "id" = '${STRANDED_ENABLED}'`)
    return true
  } catch {
    return false
  }
}

async function markerPresent(sql: postgres.Sql): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM "__migration_marker" WHERE "marker" = ${MIGRATION}`
  return rows.length > 0
}

async function trackedPresent(sql: postgres.Sql): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
  return rows.length > 0
}

async function policyRevision(sql: postgres.Sql): Promise<number> {
  const [row] = await sql`SELECT "policy_revision" FROM "tenant" WHERE "id" = ${TENANT_ID}`
  return Number(row?.policy_revision ?? -1)
}

async function seedBrokenDeployment(sql: postgres.Sql): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${TENANT_ID}, 'MCP Heal Tenant', 'mcp-heal-tenant', ${TENANT_ID}, ${TENANT_ID}, ${await testAuditSigningKeyEnc()})
  `
  const servers: ReadonlyArray<readonly [string, string, string, boolean, string | null]> = [
    [STRANDED_ENABLED, "stranded-enabled", "draft", true, null],
    [STRANDED_DISABLED, "stranded-disabled", "draft", false, null],
    [ARCHIVED, "legacy-archived", "archived", false, "stdio_decommissioned"],
    [STRANDED_PENDING, "stranded-pending", "pending_approval", true, null],
  ]
  for (const [id, name, approvalState, enabled, archivedReason] of servers) {
    await sql`
      INSERT INTO "mcp_server" ("id", "tenant_id", "name", "type", "url", "enabled", "approval_state", "archived_reason")
      VALUES (
        ${id}, ${TENANT_ID}, ${name}, 'remote', ${`https://${name}.invalid/mcp`},
        ${enabled}, ${approvalState}, ${archivedReason}
      )
    `
  }
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(urlForDatabase("postgres"), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)(`${MIGRATION} — heals a broken deployment on boot (real Postgres)`, () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("an upgrade repairs the deployment with no operator command, and repeats cleanly", async () => {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }

    const { initDbForScripts } = await import("#db")
    initDbForScripts(urlForDatabase(SCRATCH_DB))
    const { runAutoMigrations } = await import("./auto-migrate")

    await runAutoMigrations()

    const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1 })
    try {
      await runRollback(inspector)
      expect(await markerPresent(inspector)).toBe(false)
      expect(await trackedPresent(inspector)).toBe(false)
      expect(await columnDefault(inspector)).toContain("draft")

      await seedBrokenDeployment(inspector)
      expect(await approvalStates(inspector)).toEqual({
        [STRANDED_ENABLED]: "draft",
        [STRANDED_DISABLED]: "draft",
        [ARCHIVED]: "archived",
        [STRANDED_PENDING]: "pending_approval",
      })
      const revisionBeforeHeal = await policyRevision(inspector)

      await runAutoMigrations()

      expect(await approvalStates(inspector)).toEqual({
        [STRANDED_ENABLED]: "approved",
        [STRANDED_DISABLED]: "approved",
        [ARCHIVED]: "archived",
        [STRANDED_PENDING]: "approved",
      })
      expect(await markerPresent(inspector)).toBe(true)
      expect(await trackedPresent(inspector)).toBe(true)
      expect(await columnDefault(inspector)).toContain("approved")
      expect(await policyRevision(inspector)).toBeGreaterThan(revisionBeforeHeal)

      expect(await checkAllows(inspector, "pending_approval")).toBe(false)
      expect(await checkAllows(inspector, "approved")).toBe(true)

      const settled = await approvalStates(inspector)
      const settledRevision = await policyRevision(inspector)
      const settledConstraint = await inspector`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'mcp_server_approval_state_check' AND conrelid = 'public.mcp_server'::regclass
      `

      await runAutoMigrations()

      expect(await approvalStates(inspector)).toEqual(settled)
      expect(await policyRevision(inspector)).toBe(settledRevision)
      expect([
        ...(await inspector`
          SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname = 'mcp_server_approval_state_check' AND conrelid = 'public.mcp_server'::regclass
        `),
      ]).toEqual([...settledConstraint])

      await runRollback(inspector)
      expect(await checkAllows(inspector, "pending_approval")).toBe(true)
      await inspector`UPDATE "mcp_server" SET "approval_state" = 'approved' WHERE "id" = ${STRANDED_ENABLED}`
      expect(await columnDefault(inspector)).toContain("draft")
      expect(await markerPresent(inspector)).toBe(false)
      expect(await trackedPresent(inspector)).toBe(false)
      expect(await approvalStates(inspector)).toEqual(settled)

      await runAutoMigrations()
      expect(await approvalStates(inspector)).toEqual(settled)
      expect(await checkAllows(inspector, "pending_approval")).toBe(false)
      expect(await checkAllows(inspector, "approved")).toBe(true)
    } finally {
      await inspector.end()
    }
  }, 600_000)
})
