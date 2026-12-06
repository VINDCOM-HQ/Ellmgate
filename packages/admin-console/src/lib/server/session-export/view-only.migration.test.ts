import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"

const MIGRATION = "0249_session_export_view_only"
const SCRATCH_DB = `admin_console_test_export_view_only_${randomBytes(6).toString("hex")}`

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
const forwardPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, "rollback", `${MIGRATION}.down.sql`)
const available =
  isDedicatedTestDatabase() && existsSync(forwardPath) && existsSync(rollbackPath) && (await serverReachable())

function statementsOf(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

async function applyAll(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of statementsOf(path)) await sql.unsafe(statement)
}

async function shape(sql: postgres.Sql): Promise<{ allowImportColumn: boolean; tracked: boolean }> {
  const columns = await sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'session_export_policy' AND column_name = 'allow_import'
  `
  const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
  return { allowImportColumn: columns.length > 0, tracked: tracked.length > 0 }
}

async function rejection(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    return error instanceof postgres.PostgresError ? error.code : "unknown"
  }
}

type Seeded = { readonly tenantId: string; readonly exportId: string }

async function seed(sql: postgres.Sql): Promise<Seeded> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await sql`INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${tenantId}, ${tenantId}, ${tenantId}, ${tenantId}, ${tenantId}, ${await testAuditSigningKeyEnc()})`
  await sql`
    INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name)
    VALUES (${userId}, ${tenantId}, 'o', 'o', 'owner@example.test', 'Owner')
  `
  const [exported] = await sql`
    INSERT INTO session_export (tenant_id, owner_user_id, title_enc, expires_at)
    VALUES (${tenantId}, ${userId}, 'ek2:x', now() + interval '1 day') RETURNING id
  `
  const exportId = String(exported!.id)
  await sql`
    INSERT INTO session_export_grant (tenant_id, export_id, subject_type, subject_id, access)
    VALUES (${tenantId}, ${exportId}, 'user', ${randomUUID()}, 'view_import'), (${tenantId}, ${exportId}, 'role', ${randomUUID()}, 'view')
  `
  return { tenantId, exportId }
}

async function grantAccess(sql: postgres.Sql, exportId: string): Promise<string[]> {
  const rows = await sql`SELECT access FROM session_export_grant WHERE export_id = ${exportId} ORDER BY access`
  return rows.map((row) => String(row.access))
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(urlForDatabase("postgres"), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)(`${MIGRATION} on a throwaway Postgres`, () => {
  afterAll(async () => {
    if (available) await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test(
    "turns import grants into view grants, locks the value, drops the import switch and rolls back",
    async () => {
      const admin = postgres(urlForDatabase("postgres"), { max: 1 })
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
        await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
      } finally {
        await admin.end()
      }

      const { initDbForScripts } = await import("#db")
      initDbForScripts(urlForDatabase(SCRATCH_DB))
      const { runAutoMigrations } = await import("../auto-migrate")
      await runAutoMigrations()

      const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1, onnotice: () => {} })
      try {
        expect(await shape(inspector)).toEqual({ allowImportColumn: false, tracked: true })

        await applyAll(inspector, rollbackPath)
        expect(await shape(inspector)).toEqual({ allowImportColumn: true, tracked: false })
        const seeded = await seed(inspector)
        expect(await grantAccess(inspector, seeded.exportId)).toEqual(["view", "view_import"])

        await applyAll(inspector, forwardPath)
        expect(await grantAccess(inspector, seeded.exportId)).toEqual(["view", "view"])
        expect(await shape(inspector)).toEqual({ allowImportColumn: false, tracked: false })
        expect(
          await rejection(
            () =>
              inspector`INSERT INTO session_export_grant (tenant_id, export_id, subject_type, subject_id, access) VALUES (${seeded.tenantId}, ${seeded.exportId}, 'department', ${randomUUID()}, 'view_import')`,
          ),
        ).toBe("23514")

        await applyAll(inspector, forwardPath)
        expect(await grantAccess(inspector, seeded.exportId)).toEqual(["view", "view"])

        await applyAll(inspector, rollbackPath)
        await applyAll(inspector, rollbackPath)
        expect(await shape(inspector)).toEqual({ allowImportColumn: true, tracked: false })

        await runAutoMigrations()
        expect(await shape(inspector)).toEqual({ allowImportColumn: false, tracked: true })
        expect(await grantAccess(inspector, seeded.exportId)).toEqual(["view", "view"])
      } finally {
        await inspector.end()
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
