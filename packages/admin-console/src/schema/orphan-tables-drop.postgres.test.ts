import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseMigrationStatements, runMigrations, type Sql } from "../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../lib/server/scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../lib/server/pg-test-timeouts.test-fixture"

const MIGRATION = "0227_drop_orphan_tables"
const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url))
const ORPHAN_TABLES = ["managed_lsp", "managed_lsp_artifact", "user_provider_credential"] as const

type TableDefinition = {
  columns: string[]
  constraints: string[]
  indexes: string[]
  security: string
  policies: string[]
  triggers: string[]
}

const available = await scratchPostgresAvailable()
if (!available) console.warn("[orphan-tables-drop.postgres] skipped — needs a reachable local test DATABASE_URL")

async function laterRollbacks(): Promise<string[]> {
  const later = (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith(".sql") && file > `${MIGRATION}.sql`)
    .map((file) => file.replace(/\.sql$/, ""))
    .sort()
    .reverse()
  return later.map((name) => join(MIGRATIONS_DIR, "rollback", `${name}.down.sql`))
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(await readFile(path, "utf-8"))) await sql.unsafe(statement)
}

async function bootFully(scratch: ScratchDatabase) {
  return runMigrations(scratch.sql, { migrationsDir: MIGRATIONS_DIR, logPrefix: "[test]" })
}

async function present(sql: Sql): Promise<string[]> {
  const rows = await sql`
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN ${sql([...ORPHAN_TABLES])}
    ORDER BY relname
  `
  return rows.map((row) => String(row.relname))
}

async function describeTable(sql: Sql, table: string): Promise<TableDefinition> {
  const columns = await sql`
    SELECT attname, format_type(atttypid, atttypmod) AS type, attnotnull,
           pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = ${`public.${table}`}::regclass AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  `
  const constraints = await sql`
    SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid = ${`public.${table}`}::regclass ORDER BY conname
  `
  const indexes = await sql`
    SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ${table} ORDER BY indexname
  `
  const [security] = await sql`
    SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ${`public.${table}`}::regclass
  `
  const policies = await sql`
    SELECT policyname, permissive, cmd, qual, with_check FROM pg_policies WHERE tablename = ${table} ORDER BY policyname
  `
  const triggers = await sql`
    SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger
    WHERE tgrelid = ${`public.${table}`}::regclass AND NOT tgisinternal ORDER BY tgname
  `
  return {
    columns: columns.map(
      (row) => `${row.attname} ${row.type} ${row.attnotnull ? "not null" : "null"} ${row.default_expr ?? ""}`,
    ),
    constraints: constraints.map((row) => `${row.conname}: ${row.def}`),
    indexes: indexes.map((row) => String(row.indexdef)),
    security: `rls=${security?.relrowsecurity} force=${security?.relforcerowsecurity}`,
    policies: policies.map((row) => JSON.stringify(row)),
    triggers: triggers.map((row) => `${row.tgname}: ${row.def}`),
  }
}

async function describeOrphans(sql: Sql): Promise<Record<string, TableDefinition>> {
  const entries = await Promise.all(
    ORPHAN_TABLES.map(async (table) => [table, await describeTable(sql, table)] as const),
  )
  return Object.fromEntries(entries)
}

async function seedOrphanRows(sql: Sql): Promise<void> {
  const [tenant] = await sql`SELECT "id" FROM "tenant" LIMIT 1`
  const tenantId = tenant
    ? String(tenant.id)
    : String(
        (
          await sql`
            INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
            VALUES (${randomUUID()}, 'orphan-drop', ${`orphan-drop-${randomUUID()}`}, ${randomUUID()}, ${randomUUID()}, ${await testAuditSigningKeyEnc()})
            RETURNING "id"
          `
        )[0]!.id,
      )
  const userId = randomUUID()
  await sql`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${userId}, ${tenantId}, ${userId}, ${userId}, ${`orphan-${userId}@example.invalid`}, 'orphan-drop')
  `
  const [lsp] = await sql`
    INSERT INTO "managed_lsp" ("tenant_id", "name") VALUES (${tenantId}, 'gopls') RETURNING "id"
  `
  await sql`
    INSERT INTO "managed_lsp_artifact" ("tenant_id", "lsp_id", "platform", "arch", "version", "filename", "sha256", "size_bytes", "active")
    VALUES (${tenantId}, ${lsp!.id}, 'linux', 'x64', '1.0.0', 'gopls.tgz', ${"a".repeat(64)}, 10, true)
  `
  await sql`
    INSERT INTO "user_provider_credential" ("tenant_id", "user_id", "provider_id", "auth_type", "credential_enc")
    VALUES (${tenantId}, ${userId}, 'openai', 'api', 'enc:v1')
  `
}

describe.skipIf(!available)("migration 0227 drops the orphan managed_lsp and user_provider_credential tables", () => {
  let reference: ScratchDatabase | undefined
  let scratch: ScratchDatabase | undefined
  let expected: Record<string, TableDefinition>

  beforeAll(async () => {
    reference = await createScratchDatabase(scratchDatabaseName("orphan_ref"), (file) => file < `${MIGRATION}.sql`)
    await reference.migrate()
    expected = await describeOrphans(reference.sql)
    scratch = await createScratchDatabase(scratchDatabaseName("orphan_drop"), () => true)
    await scratch.migrate()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await reference?.drop()
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("the schema just before 0227 still has all three tables, so the drop is not vacuous", async () => {
    expect(await present(reference!.sql)).toEqual([...ORPHAN_TABLES])
    expect(expected.managed_lsp_artifact!.indexes.join("\n")).toContain("managed_lsp_artifact_active_uniq")
  })

  test("a fresh install ends without the three tables and records 0227", async () => {
    expect(await present(scratch!.sql)).toEqual([])
    expect(await scratch!.sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`).toHaveLength(1)
  })

  test(
    "a second boot does not bring them back",
    async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect((await bootFully(scratch!)).pendingApplied).toEqual([])
        expect(await present(scratch!.sql)).toEqual([])
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test(
    "the rollback recreates them exactly as 0004, 0052, 0143 and 0144 left them, and the next boot drops them again",
    async () => {
      for (const path of await laterRollbacks()) await applyFile(scratch!.sql, path)
      await applyFile(scratch!.sql, join(MIGRATIONS_DIR, "rollback", `${MIGRATION}.down.sql`))
      expect(await present(scratch!.sql)).toEqual([...ORPHAN_TABLES])
      expect(await describeOrphans(scratch!.sql)).toEqual(expected)
      expect(await scratch!.sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`).toHaveLength(0)

      await seedOrphanRows(scratch!.sql)
      const result = await bootFully(scratch!)
      expect(result.pendingApplied[0]).toBe(MIGRATION)
      expect(await present(scratch!.sql)).toEqual([])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
