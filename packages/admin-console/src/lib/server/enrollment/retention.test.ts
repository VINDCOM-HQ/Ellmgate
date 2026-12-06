import { describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const dialect = new PgDialect()
const executed: SQL[] = []

mock.module("#db", () => ({
  db: () => ({
    execute: async (query: SQL) => {
      executed.push(query)
      return [{ id: "a" }]
    },
  }),
  withTenantDbTransaction: async () => [],
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const {
  ENROLLMENT_RETENTION_BATCH_SIZE,
  ENROLLMENT_RETENTION_MAX_BATCHES,
  clearExpiredActivationAddressesBatch,
  CREDENTIAL_EVENT_RETENTION_SECONDS,
  drainInBatches,
  purgeClosedActivationsBatch,
  purgeExpiredCredentialEventsBatch,
} = await import("./retention")
const { purgeStaleGatewayHeartbeatsBatch } = await import("./gateway-device-heartbeat")

describe("enrolment retention", () => {
  it("clears activation IP addresses older than 90 days and nothing else", async () => {
    executed.length = 0
    expect(await clearExpiredActivationAddressesBatch(25)).toBe(1)
    const query = dialect.sqlToQuery(executed[0] as SQL)
    expect(query.sql).toContain('UPDATE "enrollment_activation" SET "ip_address" = NULL')
    expect(query.sql).toContain('"enrollment_activation"."ip_address" IS NOT NULL')
    expect(query.sql).toContain("$1::timestamptz - make_interval(days => $2)")
    expect(query.params).toEqual([expect.any(String), 90, 25])
    expect(query.sql).not.toContain("audit_trail")
  })

  it("purges only revoked or unenrolled activations closed more than 90 days ago", async () => {
    executed.length = 0
    expect(await purgeClosedActivationsBatch(10)).toBe(1)
    const query = dialect.sqlToQuery(executed[0] as SQL)
    expect(query.sql).toContain('DELETE FROM "enrollment_activation"')
    expect(query.sql).toContain("IN ('revoked', 'unenrolled')")
    expect(query.sql).not.toContain("'active'")
    expect(query.params).toEqual([expect.any(String), 90, 10])
    expect(query.sql).not.toContain("audit_trail")
  })

  it("drains full batches, stops at a partial one and caps a single run", async () => {
    const sizes = [ENROLLMENT_RETENTION_BATCH_SIZE, 3]
    expect(await drainInBatches(async () => sizes.shift() ?? 0)).toBe(ENROLLMENT_RETENTION_BATCH_SIZE + 3)
    let calls = 0
    await drainInBatches(async () => {
      calls += 1
      return ENROLLMENT_RETENTION_BATCH_SIZE
    })
    expect(calls).toBe(ENROLLMENT_RETENTION_MAX_BATCHES)
  })

  it("purges gateway heartbeats last seen more than 35 days ago, in batches, outside the ingest path", async () => {
    executed.length = 0
    expect(await purgeStaleGatewayHeartbeatsBatch(50)).toBe(1)
    const query = dialect.sqlToQuery(executed[0] as SQL)
    expect(query.sql).toContain('DELETE FROM "gateway_device_heartbeat"')
    expect(query.sql).toContain("$1::timestamptz - make_interval(days => $2)")
    expect(query.params).toEqual([expect.any(String), 35, 50])
  })

  it("purges credential events only once they are older than the feed's since window plus its overlap", async () => {
    executed.length = 0
    expect(CREDENTIAL_EVENT_RETENTION_SECONDS).toBe(93_600 + 120)
    expect(await purgeExpiredCredentialEventsBatch(40)).toBe(1)
    const query = dialect.sqlToQuery(executed[0] as SQL)
    expect(query.sql).toContain('DELETE FROM "user_credential_event"')
    expect(query.sql).toContain('"user_credential_event"."occurred_at" < $1::timestamptz - make_interval(secs => $2)')
    expect(query.sql).toContain("LIMIT $3")
    expect(query.params).toEqual([expect.any(String), 93_720, 40])
  })
})
