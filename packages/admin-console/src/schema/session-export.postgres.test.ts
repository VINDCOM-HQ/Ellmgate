import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { copyFile, readdir, readFile } from "node:fs/promises"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements, runMigrations, type Sql } from "../../scripts/run-migrations"

const migrationsDir = join(import.meta.dir, "../../migrations")
const migrationName = "0204_session_exports"
const migrationFile = join(migrationsDir, `${migrationName}.sql`)
const rollbackFile = join(migrationsDir, `rollback/${migrationName}.down.sql`)
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_session_exports_${suffix}`
const appRole = `session_export_rls_test_${suffix}`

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
  const url = configuredUrl()
  if (!url || !/test/i.test(url.pathname) || !["localhost", "127.0.0.1"].includes(url.hostname)) return false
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

const available = await serverReachable()
if (!available) console.warn("[session-export.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

async function stageMigrations(includeTarget: boolean): Promise<ScratchDir> {
  const dir = await createScratchDir("ellmgate-session-export-migrations")
  const files = (await readdir(migrationsDir)).filter(
    (file) => file.endsWith(".sql") && (file < "0203" || (includeTarget && file === `${migrationName}.sql`)),
  )
  for (const file of files) await copyFile(join(migrationsDir, file), join(dir.path, file))
  return dir
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(await readFile(path, "utf8"))) await sql.unsafe(statement)
}

async function rejection(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run()
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}

async function legacyAuditCounts(sql: Sql): Promise<Array<{ tenant: string; invalidated: number }>> {
  const rows = await sql`
    SELECT tenant_id::text AS tenant, (details->>'invalidated')::int AS invalidated
    FROM audit_trail WHERE action = 'session_export.legacy_invalidated' ORDER BY tenant_id
  `
  return rows.map((row) => ({ tenant: String(row.tenant), invalidated: Number(row.invalidated) }))
}

describe.skipIf(!available)("0204 session exports: real PostgreSQL", () => {
  const stagedDirs: ScratchDir[] = []

  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
    await Promise.all(stagedDirs.map((dir) => removeScratchDir(dir)))
  }, 60_000)

  test("purges legacy bundles once, re-runs cleanly, isolates tenants and rolls back", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
      await admin.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    } finally {
      await admin.end()
    }
    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      const beforeScratch = await stageMigrations(false)
      const withTargetScratch = await stageMigrations(true)
      stagedDirs.push(beforeScratch, withTargetScratch)
      const before = beforeScratch.path
      const withTarget = withTargetScratch.path
      await runMigrations(sql, { migrationsDir: before, logPrefix: "[test]" })

      const tenantA = randomUUID()
      const tenantB = randomUUID()
      for (const id of [tenantA, tenantB]) {
        await sql`INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${id}, ${id}, ${id}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})`
      }
      const userA = randomUUID()
      const userB = randomUUID()
      await sql`
        INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name)
        VALUES (${userA}, ${tenantA}, 'a', 'a', 'a@example.test', 'A'), (${userB}, ${tenantB}, 'b', 'b', 'b@example.test', 'B')
      `
      const legacy = (tenant: string, user: string, bundleEnc: string | null, revoked: boolean) => sql`
        INSERT INTO shared_session (tenant_id, shared_by_user_id, shared_by_email, title, exported_at, bundle_size, bundle, bundle_enc, revoked_at)
        VALUES (${tenant}, ${user}, 'x@example.test', 'legacy title', 1, 10,
                ${bundleEnc ? null : sql.json({ legacy: true })}, ${bundleEnc}, ${revoked ? sql`now()` : null})
      `
      await legacy(tenantA, userA, "enc:one", false)
      await legacy(tenantA, userA, null, false)
      await legacy(tenantA, userA, "enc:two", true)
      await sql`
        INSERT INTO shared_session (tenant_id, shared_by_user_id, shared_by_email, title, exported_at, bundle_size, revoked_at)
        VALUES (${tenantA}, ${userA}, 'x@example.test', 'already purged', 1, 0, now())
      `
      await legacy(tenantB, userB, "enc:three", false)

      const first = await runMigrations(sql, { migrationsDir: withTarget, logPrefix: "[test]" })
      expect(first.pendingApplied).toEqual([migrationName])

      const [remaining] = await sql`
        SELECT count(*)::int AS n FROM shared_session WHERE bundle IS NOT NULL OR bundle_enc IS NOT NULL OR revoked_at IS NULL
      `
      expect(remaining).toEqual({ n: 0 })
      const expectedCounts = [
        { tenant: tenantA, invalidated: 3 },
        { tenant: tenantB, invalidated: 1 },
      ].sort((left, right) => left.tenant.localeCompare(right.tenant))
      expect(await legacyAuditCounts(sql)).toEqual(expectedCounts)

      await runMigrations(sql, { migrationsDir: withTarget, logPrefix: "[test]" })
      await applyFile(sql, migrationFile)
      expect(await legacyAuditCounts(sql)).toEqual(expectedCounts)

      const rls = await sql`
        SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relname IN ('session_export', 'session_export_grant', 'session_export_policy') ORDER BY relname
      `
      expect(rls.map((row) => ({ ...row }))).toEqual([
        { relname: "session_export", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "session_export_grant", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "session_export_policy", relrowsecurity: true, relforcerowsecurity: true },
      ])

      const insertExport = (tenant: string, owner: string, extra: string = "") =>
        sql.unsafe(
          `INSERT INTO session_export (tenant_id, owner_user_id, title_enc, expires_at${extra ? `, ${extra.split("=")[0]}` : ""})
           VALUES ($1, $2, 'ek2:x', now() + interval '1 day'${extra ? `, ${extra.split("=").slice(1).join("=")}` : ""}) RETURNING id`,
          [tenant, owner],
        )
      const [exportA] = await insertExport(tenantA, userA)
      await insertExport(tenantB, userB)
      expect(await rejection(() => insertExport(tenantA, userA, "purpose='public'"))).toBe("23514")
      expect(await rejection(() => insertExport(tenantA, userA, "tag='Bad Tag'"))).toBe("23514")
      expect(
        await rejection(
          () =>
            sql`INSERT INTO session_export (tenant_id, owner_user_id, title_enc, expires_at, origin, content_enc) VALUES (${tenantA}, ${userA}, 'x', now() + interval '1 day', 'gateway', 'ek2:y')`,
        ),
      ).toBe("23514")
      expect(
        await rejection(
          () =>
            sql`INSERT INTO session_export (tenant_id, owner_user_id, title_enc, expires_at) VALUES (${tenantA}, ${userA}, 'x', now() - interval '1 day')`,
        ),
      ).toBe("23514")
      expect(
        await rejection(
          () =>
            sql`INSERT INTO session_export_grant (tenant_id, export_id, subject_type, subject_id, include_sub_departments) VALUES (${tenantA}, ${exportA!.id}, 'user', ${userA}, true)`,
        ),
      ).toBe("23514")
      expect(
        await rejection(
          () => sql`INSERT INTO session_export_policy (tenant_id, max_bundle_bytes) VALUES (${tenantA}, 26214401)`,
        ),
      ).toBe("23514")

      await sql.unsafe(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON session_export, session_export_grant, session_export_policy TO "${appRole}"`,
      )
      const visibleTo = (tenant: string) =>
        sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
          await tx`SELECT set_config('app.tenant_id', ${tenant}, true)`
          return tx`SELECT tenant_id::text AS tenant FROM session_export`
        })
      expect((await visibleTo(tenantA)).map((row) => row.tenant)).toEqual([tenantA])
      expect((await visibleTo(tenantB)).map((row) => row.tenant)).toEqual([tenantB])
      expect(
        await rejection(() =>
          sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
            await tx`SELECT set_config('app.tenant_id', ${tenantA}, true)`
            await tx`INSERT INTO session_export (tenant_id, owner_user_id, title_enc, expires_at) VALUES (${tenantB}, ${userB}, 'x', now() + interval '1 day')`
          }),
        ),
      ).toBe("42501")

      await applyFile(sql, rollbackFile)
      const [tables] = await sql`
        SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('session_export', 'session_export_grant', 'session_export_policy')
      `
      expect(tables).toEqual({ n: 0 })
      const [tracked] = await sql`SELECT count(*)::int AS n FROM "__migrations" WHERE name = ${migrationName}`
      expect(tracked).toEqual({ n: 0 })

      const again = await runMigrations(sql, { migrationsDir: withTarget, logPrefix: "[test]" })
      expect(again.pendingApplied).toEqual([migrationName])
      const [restored] = await sql`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'session_export'`
      expect(restored).toEqual({ n: 1 })
      expect(await legacyAuditCounts(sql)).toEqual(expectedCounts)
    } finally {
      await sql.end()
    }
  }, 180_000)
})
