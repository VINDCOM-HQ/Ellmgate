import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import postgres from "postgres"

const TEST_URL = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const TENANT = "a0000000-0000-4000-8000-0000000000a1"
const USER = "b0000000-0000-4000-8000-0000000000b1"

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  if (!parsed.pathname.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
  if (process.env.DATABASE_URL !== url) throw new Error("refusing to run: DATABASE_URL must equal the throwaway URL")
}

describe.skipIf(!TEST_URL)("usage ledger on throwaway Postgres", () => {
  let sql: postgres.Sql
  let recordUsageEntry: typeof import("./usage-ledger").recordUsageEntry

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${TENANT}, 'Ledger', 'ledger-tenant', ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()})
      ON CONFLICT DO NOTHING
    `
    await sql`
      INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
      VALUES (${USER}, ${TENANT}, 'oid-ledger', 'oid-ledger', 'ledger@example.com', 'Ledger')
      ON CONFLICT DO NOTHING
    `
    await sql`DELETE FROM "token_usage_event" WHERE "tenant_id" = ${TENANT}`
    await sql`DELETE FROM "token_usage_daily" WHERE "tenant_id" = ${TENANT}`
    recordUsageEntry = (await import("./usage-ledger")).recordUsageEntry
  })

  afterAll(async () => {
    if (sql) {
      await sql`DELETE FROM "tenant" WHERE "id" = ${TENANT}`
      await sql.end()
    }
  })

  function entry(traceId: string | null) {
    return {
      tenantId: TENANT,
      userId: USER,
      agentId: null,
      usageSource: "tui" as const,
      sessionId: "s-ledger",
      traceId,
      model: "gpt-x",
      provider: "openai",
      inputTokens: 100,
      outputTokens: 10,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroCents: 5,
      valuation: {
        costMicroCents: 5,
        pricingStatus: "priced" as const,
        pricingSource: "admin_override" as const,
        pricingRates: { inputPerMillion: 1, outputPerMillion: 1, cacheReadPerMillion: 1, cacheWritePerMillion: 1 },
        currency: "USD" as const,
      },
      measurementSource: "reported" as const,
      latencyMs: null,
      eventTime: new Date("2026-10-06T10:00:00.000Z"),
    }
  }

  it("records each trace exactly once under concurrent retries", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => recordUsageEntry(entry("trace-concurrent"))))
    expect(results.filter((result) => result.recorded)).toHaveLength(1)
    const events = await sql`SELECT count(*)::int AS n FROM "token_usage_event" WHERE "tenant_id" = ${TENANT}`
    const daily = await sql`
      SELECT "input_tokens", "request_count" FROM "token_usage_daily" WHERE "tenant_id" = ${TENANT}
    `
    expect(events[0]?.n).toBe(1)
    expect(daily.map((row) => [Number(row.input_tokens), row.request_count])).toEqual([[100, 1]])
  })

  it("aggregates distinct traces into one NULL-keyed daily row", async () => {
    await recordUsageEntry(entry("trace-a"))
    await recordUsageEntry(entry(null))
    const daily = await sql`
      SELECT "input_tokens", "request_count", "cost_micro_cents" FROM "token_usage_daily" WHERE "tenant_id" = ${TENANT}
    `
    expect(daily.map((row) => [Number(row.input_tokens), row.request_count, Number(row.cost_micro_cents)])).toEqual([
      [300, 3, 15],
    ])
    const sources = await sql`SELECT DISTINCT "usage_source" FROM "token_usage_event" WHERE "tenant_id" = ${TENANT}`
    expect(sources.map((row) => row.usage_source)).toEqual(["tui"])
  })
})
