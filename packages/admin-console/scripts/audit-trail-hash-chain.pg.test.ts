import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ConfigIntegrity } from "@vindcom/platform-core/security/config-integrity"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import { verifyAuditChain, type AuditChainReport } from "../src/lib/server/audit-chain-verify"
import { auditGenesisHash, auditSignatureContent } from "@vindcom/platform-core/security/audit-integrity"
import { purgeBatchSql } from "../src/lib/server/observability-retention"
import {
  MIGRATION_CHAIN_TIMEOUT_MS,
  SCRATCH_TEARDOWN_TIMEOUT_MS,
} from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.AUDIT_CHAIN_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0208_audit_trail_hash_chain"
const HOME = "a0000000-0000-4000-8000-000000000001"
const FOREIGN = "a0000000-0000-4000-8000-0000000000ff"
const TAMPER = "a0000000-0000-4000-8000-0000000000aa"
const UNSIGNED = "a0000000-0000-4000-8000-0000000000bb"
const ACTOR = "b0000000-0000-4000-8000-000000000001"
const OTHER_ACTOR = "b0000000-0000-4000-8000-000000000002"
const SIGNING_KEY = "throwaway-audit-signing-key"
const DAY_MS = 86_400_000
const dialect = new PgDialect()

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

function scratchUrlFor(url: string, database: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return parsed.toString()
}

function scratchDatabaseName(url: string): string {
  const base = new URL(url).pathname.replace(/^\//, "").slice(0, 40)
  return `${base}_chain_${randomBytes(6).toString("hex")}`
}

async function createScratch(url: string, database: string): Promise<void> {
  const maintenance = postgres(url, { max: 1, onnotice: () => {} })
  try {
    await maintenance.unsafe(`CREATE DATABASE "${database}"`)
  } finally {
    await maintenance.end()
  }
}

async function dropScratch(url: string, database: string): Promise<void> {
  const maintenance = postgres(url, { max: 1, onnotice: () => {} })
  try {
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
  } finally {
    await maintenance.end()
  }
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

function executorFor(sql: Sql) {
  return async (query: SQL): Promise<unknown> => {
    const compiled = dialect.sqlToQuery(query)
    return sql.unsafe(compiled.sql, compiled.params as never[])
  }
}

function verify(sql: Sql, tenantId: string, batchSize = 7): Promise<AuditChainReport> {
  return verifyAuditChain(tenantId, {
    execute: executorFor(sql),
    batchSize,
    signingKey: async () => SIGNING_KEY,
  })
}

async function insertTenant(sql: Sql, id: string, slug: string): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${slug}, ${slug}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    ON CONFLICT DO NOTHING
  `
}

async function signRow(input: {
  tenantId: string
  action: string
  resource: string
  details: Record<string, unknown>
  ipAddress: string | null
}): Promise<{ signature: string; signedAt: string }> {
  const signedAt = new Date().toISOString()
  const signature = await ConfigIntegrity.sign(
    auditSignatureContent({ ...input, actorId: ACTOR, resourceId: null, signedAt }),
    SIGNING_KEY,
  )
  return { signature, signedAt }
}

async function insertPlain(sql: Sql, tenantId: string, action: string, createdAt?: string): Promise<void> {
  const details = { action, nested: { b: 2, a: 1 } }
  const { signature, signedAt } = await signRow({
    tenantId,
    action,
    resource: "chain_test",
    details,
    ipAddress: "203.0.113.7",
  })
  await sql`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "ip_address", "created_at", "signature", "signed_at")
    VALUES (${tenantId}, ${ACTOR}, ${action}, 'chain_test', ${sql.json(details)},
            '203.0.113.7', ${createdAt ?? new Date().toISOString()}, ${signature}, ${signedAt})
  `
}

async function insertPreChain(sql: Sql, tenantId: string, action: string, createdAt: string): Promise<void> {
  await sql`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "ip_address", "created_at")
    VALUES (${tenantId}, ${ACTOR}, ${action}, 'chain_test', ${sql.json({ action })}, '203.0.113.7', ${createdAt})
  `
}

async function insertUnsigned(sql: Sql, tenantId: string, action: string): Promise<void> {
  await sql`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "ip_address")
    VALUES (${tenantId}, ${ACTOR}, ${action}, 'chain_test', ${sql.json({ action })}, '203.0.113.7')
  `
}

async function insertSigned(sql: Sql, tenantId: string, action: string): Promise<void> {
  const details = { method: "PUT", path: "/api/v1/branding", status: 200, after: { appName: "Café ☕" } }
  const { signature, signedAt } = await signRow({
    tenantId,
    action,
    resource: "branding",
    details,
    ipAddress: "203.0.113.7",
  })
  await sql`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "ip_address", "signature", "signed_at")
    VALUES (${tenantId}, ${ACTOR}, ${action}, 'branding', ${sql.json(details)}, '203.0.113.7', ${signature}, ${signedAt})
  `
}

async function insertPep(sql: Sql, tenantId: string, actor: string, sequence: number): Promise<number> {
  const details = { deviceId: "device-hash-1", sequence }
  const signedAt = new Date().toISOString()
  const signature = await ConfigIntegrity.sign(
    auditSignatureContent({
      tenantId,
      actorId: actor,
      action: "agent.tool.allowed",
      resource: "agent_pep",
      resourceId: null,
      details,
      ipAddress: null,
      signedAt,
    }),
    SIGNING_KEY,
  )
  const rows = await sql`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "signature", "signed_at")
    VALUES (${tenantId}, ${actor}, 'agent.tool.allowed', 'agent_pep', ${sql.json(details)}, ${signature}, ${signedAt})
    ON CONFLICT DO NOTHING
    RETURNING "id"
  `
  return rows.length
}

async function headOf(sql: Sql, tenantId: string) {
  const rows =
    await sql`SELECT last_seq::int AS last_seq, last_hash, pruned_through_seq::int AS pruned FROM audit_chain_head WHERE tenant_id = ${tenantId}`
  return rows[0]
}

async function withTriggerDisabled(sql: Sql, trigger: string, body: () => Promise<void>): Promise<void> {
  await sql.unsafe(`ALTER TABLE audit_trail DISABLE TRIGGER ${trigger}`)
  try {
    await body()
  } finally {
    await sql.unsafe(`ALTER TABLE audit_trail ENABLE TRIGGER ${trigger}`)
  }
}

describe.skipIf(!TEST_URL)("audit trail hash chain (throwaway Postgres)", () => {
  let sql: Sql
  let pool: Sql
  let scratchDatabase: string | null = null

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    const database = scratchDatabaseName(TEST_URL!)
    await createScratch(TEST_URL!, database)
    scratchDatabase = database
    const scratchUrl = scratchUrlFor(TEST_URL!, database)
    sql = postgres(scratchUrl, { max: 1, onnotice: () => {} })
    pool = postgres(scratchUrl, { max: 12, onnotice: () => {} })
    const migrationsDir = resolveMigrationsDir(APP_ROOT)
    await runMigrations(sql, { migrationsDir, ensurePgvector: false })
    await applyFile(sql, join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`))
    await insertTenant(sql, HOME, "home-tenant")
    await insertTenant(sql, FOREIGN, "foreign-tenant")
    await insertTenant(sql, TAMPER, "tamper-tenant")
    await insertTenant(sql, UNSIGNED, "unsigned-tenant")
    await insertPreChain(sql, HOME, "legacy-1", new Date(Date.now() - 900 * DAY_MS).toISOString())
    await insertPreChain(sql, HOME, "legacy-2", new Date(Date.now() - 800 * DAY_MS).toISOString())
    const result = await runMigrations(sql, { migrationsDir, ensurePgvector: false })
    expect(result.pendingApplied).toEqual([MIGRATION])
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await pool?.end()
    await sql?.end()
    if (scratchDatabase) await dropScratch(TEST_URL!, scratchDatabase)
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  it("starts the chain from a genesis marker and reports older rows as pre-chain", async () => {
    const genesis =
      await sql`SELECT chain_seq::int AS seq, prev_hash, details FROM audit_trail WHERE tenant_id = ${HOME} AND action = 'audit_chain_genesis'`
    expect(genesis).toHaveLength(1)
    expect(genesis[0]?.seq).toBe(1)
    expect(genesis[0]?.prev_hash).toBe(auditGenesisHash(HOME))
    expect(genesis[0]?.details).toMatchObject({ preChainRows: 2 })
    const report = await verify(sql, HOME)
    expect(report).toMatchObject({
      ok: true,
      chainStarted: true,
      checkedRows: 1,
      preChainRows: 2,
      triggerEnabled: true,
    })
  })

  it("verifies signed rows written by the application", async () => {
    await insertSigned(sql, HOME, "update")
    await insertPlain(sql, HOME, "plain")
    const report = await verify(sql, HOME)
    expect(report.ok).toBe(true)
    expect(report.signaturesChecked).toBe(2)
    expect(report.lastSeq).toBe(3)
  })

  it("reports an unsigned row as a chain break and a missing key as unavailable", async () => {
    await insertPlain(sql, UNSIGNED, "signed-1")
    expect((await verify(sql, UNSIGNED)).ok).toBe(true)
    const keyless = await verifyAuditChain(UNSIGNED, {
      execute: executorFor(sql),
      signingKey: async () => null,
    })
    expect(keyless.brokenAt).toMatchObject({ kind: "signing_key_unavailable", seq: 1 })
    await insertUnsigned(sql, UNSIGNED, "unsigned-2")
    const report = await verify(sql, UNSIGNED)
    expect(report.ok).toBe(false)
    expect(report.brokenAt).toMatchObject({ kind: "unsigned_row", seq: 2 })
  })

  it("keeps a valid, gapless chain under concurrent inserts", async () => {
    await Promise.all(Array.from({ length: 120 }, (_, index) => insertPlain(pool, HOME, `concurrent-${index}`)))
    const report = await verify(sql, HOME, 25)
    expect(report.ok).toBe(true)
    expect(report.lastSeq).toBe(123)
    expect(report.checkedRows).toBe(123)
    const seqs =
      await sql`SELECT count(DISTINCT chain_seq)::int AS n, max(chain_seq)::int AS max FROM audit_trail WHERE tenant_id = ${HOME} AND chain_seq IS NOT NULL`
    expect(seqs[0]).toMatchObject({ n: 123, max: 123 })
  })

  it("keeps foreign tenant chains independent", async () => {
    await insertPlain(sql, FOREIGN, "foreign-1")
    const foreign = await verify(sql, FOREIGN)
    expect(foreign).toMatchObject({ ok: true, lastSeq: 1, preChainRows: 0 })
    const home = await verify(sql, HOME)
    expect(home.lastSeq).toBe(123)
  })

  it("skips a re-sent agent PEP event without breaking the chain and keys dedupe on the actor", async () => {
    expect(await insertPep(sql, HOME, ACTOR, 1)).toBe(1)
    expect(await insertPep(sql, HOME, ACTOR, 1)).toBe(0)
    expect(await insertPep(sql, HOME, OTHER_ACTOR, 1)).toBe(1)
    const report = await verify(sql, HOME)
    expect(report).toMatchObject({ ok: true, lastSeq: 125 })
  })

  it(
    "is a no-op on a second boot, which applies no migration again",
    async () => {
      const before = await headOf(sql, HOME)
      const count = await sql`SELECT count(*)::int AS n FROM audit_trail`
      const result = await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })
      expect(result.pendingApplied).toEqual([])
      expect(await headOf(sql, HOME)).toEqual(before)
      expect((await sql`SELECT count(*)::int AS n FROM audit_trail`)[0]?.n).toBe(count[0]?.n)
      expect(await sql`SELECT to_regclass('public.audit_agent_pep_seq_uidx') AS idx`).toEqual([{ idx: null }])
      expect((await verify(sql, HOME)).ok).toBe(true)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it("lets the retention sweep remove a chain prefix and still verifies from the prune boundary", async () => {
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('audit_trail.allow_delete', 'on', true)`
      const compiled = dialect.sqlToQuery(
        purgeBatchSql({ table: "audit_trail", tenantId: HOME, before: new Date(Date.now() + DAY_MS) }, 10),
      )
      await tx.unsafe(compiled.sql, compiled.params as never[])
    })
    const head = await headOf(sql, HOME)
    expect(head?.pruned).toBe(8)
    const report = await verify(sql, HOME)
    expect(report).toMatchObject({ ok: true, prunedThroughSeq: 8, firstSeq: 9, lastSeq: 125 })
  })

  it("reports an edited row as the first broken link", async () => {
    for (const action of ["t-1", "t-2", "t-3", "t-4"]) await insertPlain(sql, TAMPER, action)
    expect((await verify(sql, TAMPER)).ok).toBe(true)
    await withTriggerDisabled(sql, "audit_trail_no_update", async () => {
      await sql`UPDATE audit_trail SET details = ${sql.json({ action: "forged" })} WHERE tenant_id = ${TAMPER} AND chain_seq = 2`
    })
    const report = await verify(sql, TAMPER)
    expect(report.ok).toBe(false)
    expect(report.brokenAt).toMatchObject({ kind: "row_hash_mismatch", seq: 2 })
  })

  it("reports a deleted middle row as missing rows", async () => {
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('audit_trail.allow_delete', 'on', true)`
      await tx`DELETE FROM audit_trail WHERE tenant_id = ${HOME} AND chain_seq = 50`
    })
    const report = await verify(sql, HOME)
    expect(report.brokenAt).toMatchObject({ kind: "missing_rows", seq: 50 })
  })

  it("reports a truncated tail against the chain head", async () => {
    await insertPlain(sql, FOREIGN, "foreign-2")
    await insertPlain(sql, FOREIGN, "foreign-3")
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('audit_trail.allow_delete', 'on', true)`
      await tx`DELETE FROM audit_trail WHERE tenant_id = ${FOREIGN} AND chain_seq = 3`
    })
    const report = await verify(sql, FOREIGN)
    expect(report.brokenAt).toMatchObject({ kind: "missing_rows", seq: 3 })
  })

  it("flags rows written while the chain trigger was disabled", async () => {
    await withTriggerDisabled(sql, "audit_trail_chain_link", async () => {
      expect((await verify(sql, TAMPER)).triggerEnabled).toBe(false)
      await insertPlain(sql, TAMPER, "unchained")
    })
    const report = await verify(sql, TAMPER)
    expect(report.unchainedRows).toBe(1)
    expect(report.ok).toBe(false)
  })

  it(
    "rolls back cleanly and re-applies through the real runner",
    async () => {
      await applyFile(sql, join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`))
      expect(await sql`SELECT to_regclass('public.audit_chain_head') AS t`).toEqual([{ t: null }])
      const columns =
        await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'audit_trail' AND column_name = 'row_hash'`
      expect(columns).toHaveLength(0)
      expect(await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`).toHaveLength(0)
      const result = await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })
      expect(result.pendingApplied).toEqual([MIGRATION])
      const report = await verify(sql, HOME)
      expect(report.ok).toBe(true)
      expect(report.lastSeq).toBe(1)
      expect(report.preChainRows).toBeGreaterThan(0)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
