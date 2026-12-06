import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.TRACE_SPAN_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0259_trace_span_camel_case_attributes"
const TENANT = randomUUID()
const SLUG = `trace-camel-${TENANT.slice(0, 8)}`

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

async function storedAttributes(sql: Sql, spanId: string): Promise<Record<string, unknown>> {
  const rows = await sql`SELECT "attributes" FROM "trace_span" WHERE "tenant_id" = ${TENANT} AND "span_id" = ${spanId}`
  return (rows[0]?.attributes ?? {}) as Record<string, unknown>
}

async function indexDefinition(sql: Sql): Promise<string> {
  const rows = await sql`SELECT pg_get_indexdef('public.trace_span_tenant_request_idx'::regclass) AS definition`
  return String(rows[0]?.definition ?? "")
}

describe.skipIf(!TEST_URL)("migration 0259 trace span camelCase attributes (throwaway Postgres)", () => {
  let sql: Sql

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await runMigrations(sql, {
      migrationsDir: resolveMigrationsDir(APP_ROOT),
      ensurePgvector: false,
    })
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${TENANT}, ${SLUG}, ${SLUG}, ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()})
      ON CONFLICT DO NOTHING
    `
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (sql) await sql`DELETE FROM "trace_span" WHERE "tenant_id" = ${TENANT}`
    await sql?.end()
  })

  it("indexes the camelCase request id", async () => {
    expect(await indexDefinition(sql)).toContain("'requestId'")
  })

  it("rewrites stored snake_case keys forward and back without touching other keys", async () => {
    await applyFile(sql, join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`))
    expect(await indexDefinition(sql)).toContain("'request_id'")
    const spanId = "0123456789abcdef"
    const snake = {
      request_id: "r-1",
      model_id: "gpt-5",
      provider_id: "openai",
      prompt_tokens: 12,
      completion_tokens: 3,
      measurement_source: "estimated",
      attachment_count: 1,
      outcome: "success",
    }
    await sql`
      INSERT INTO "trace_span" ("tenant_id", "trace_id", "span_id", "name", "start_time", "status", "attributes")
      VALUES (${TENANT}, ${"t-" + TENANT}, ${spanId}, 'chat.request', now(), 'ok', ${sql.json(snake)})
    `
    await applyFile(sql, join(APP_ROOT, "migrations", `${MIGRATION}.sql`))
    expect(await storedAttributes(sql, spanId)).toEqual({
      requestId: "r-1",
      modelId: "gpt-5",
      providerId: "openai",
      promptTokens: 12,
      completionTokens: 3,
      measurementSource: "estimated",
      attachmentCount: 1,
      outcome: "success",
    })
    expect(await indexDefinition(sql)).toContain("'requestId'")
    const found = await sql`
      SELECT "span_id" FROM "trace_span" WHERE "tenant_id" = ${TENANT} AND "attributes" ->> 'requestId' = 'r-1'
    `
    expect(found.map((row) => row.span_id)).toEqual([spanId])
    await applyFile(sql, join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`))
    expect(await storedAttributes(sql, spanId)).toEqual(snake)
    await applyFile(sql, join(APP_ROOT, "migrations", `${MIGRATION}.sql`))
    expect((await storedAttributes(sql, spanId)).requestId).toBe("r-1")
  })
})
