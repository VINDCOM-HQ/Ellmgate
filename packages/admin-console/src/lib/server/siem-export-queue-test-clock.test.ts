import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import * as actualDb from "#db"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"

const dialect = new PgDialect()
const HOUR_MS = 3_600_000

let lastSuccessAt: Date | null = null
let auditQueries = 0
let executed: SQL[] = []

const emptySelect = {
  from: () => emptySelect,
  where: () => emptySelect,
  orderBy: () => emptySelect,
  limit: async () => {
    auditQueries += 1
    return []
  },
}

const tx = {
  execute: async (query: SQL) => {
    executed = [...executed, query]
    return dialect.sqlToQuery(query).sql.startsWith("\n      SELECT last_success_at")
      ? [{ last_success_at: lastSuccessAt }]
      : []
  },
  select: () => emptySelect,
}

mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (_tenantId: string, fn: (handle: typeof tx) => Promise<unknown>) => fn(tx),
}))

const { deliverSiemBatch } = await import("./siem-export-queue")

const config = {
  tenantId: "tenant-1",
  webhookUrl: "https://collector.example/siem",
  signingSecret: "secret",
  includeLogs: false,
  intervalMs: HOUR_MS,
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
  auditQueries = 0
  executed = []
})

afterEach(() => {
  clock.restore()
})

describe("SIEM export interval under the test clock", () => {
  test("a destination exported a minute ago is not due until the clock passes the interval", async () => {
    lastSuccessAt = new Date(Date.now() - 60_000)
    expect(await deliverSiemBatch(config, async () => "ok")).toEqual({ delivered: 0, pending: false })
    expect(auditQueries).toBe(0)
    clock.setOffset(2 * HOUR_MS)
    await deliverSiemBatch(config, async () => "ok")
    expect(auditQueries).toBe(1)
  })

  test("the success stamp is written from the console clock", async () => {
    lastSuccessAt = null
    clock.setOffset(5 * HOUR_MS)
    await deliverSiemBatch(config, async () => "ok")
    const stamp = executed
      .map((query) => dialect.sqlToQuery(query))
      .find((query) => query.sql.includes("last_success_at ="))
    expect(stamp?.sql).not.toContain("now()")
    const bound = stamp?.params.find((param) => typeof param === "string" && !Number.isNaN(Date.parse(param)))
    expect(Date.parse(String(bound))).toBeGreaterThanOrEqual(Date.now() + 4 * HOUR_MS)
  })
})
