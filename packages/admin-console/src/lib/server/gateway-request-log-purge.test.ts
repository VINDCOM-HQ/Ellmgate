import { describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { startTestClock } from "@vindcom/admin-console-core/clock.test-support"

const dialect = new PgDialect()
const DAY_MS = 86_400_000
const executed: SQL[] = []

mock.module("#db", () => ({
  db: () => ({
    execute: async (query: SQL) => {
      executed.push(query)
      return [{ id: "a" }, { id: "b" }]
    },
  }),
}))

const {
  GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE,
  GATEWAY_REQUEST_LOG_PURGE_MAX_BATCHES,
  purgeExpiredGatewayRequestLogBatch,
  purgeExpiredGatewayRequestLogs,
} = await import("./gateway-request-log-purge")

describe("gateway request log retention purge", () => {
  it("deletes only rows whose retention has expired by the console clock, in bounded batches", async () => {
    const clock = startTestClock()
    try {
      clock.setOffset(DAY_MS)
      expect(await purgeExpiredGatewayRequestLogBatch(10)).toBe(2)
      const query = dialect.sqlToQuery(executed[0] as SQL)
      expect(query.sql).toContain('DELETE FROM "gateway_request_log"')
      expect(query.sql).toContain('"gateway_request_log"."retention_expires_at" < $1::timestamptz')
      expect(query.sql).toContain("LIMIT $2")
      expect(query.params).toEqual([expect.any(String), 10])
      expect(Date.parse(String(query.params[0]))).toBeGreaterThanOrEqual(Date.now() + DAY_MS - 1000)
    } finally {
      clock.restore()
    }
  })

  it("keeps purging full batches and stops at the first partial batch", async () => {
    const sizes = [GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE, GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE, 7, 99]
    const calls: number[] = []
    const total = await purgeExpiredGatewayRequestLogs(async (limit) => {
      calls.push(limit)
      return sizes.shift() ?? 0
    })
    expect(total).toBe(GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE * 2 + 7)
    expect(calls.length).toBe(3)
  })

  it("caps a single run so a huge backlog cannot monopolise the database", async () => {
    let calls = 0
    await purgeExpiredGatewayRequestLogs(async () => {
      calls += 1
      return GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE
    })
    expect(calls).toBe(GATEWAY_REQUEST_LOG_PURGE_MAX_BATCHES)
  })
})
