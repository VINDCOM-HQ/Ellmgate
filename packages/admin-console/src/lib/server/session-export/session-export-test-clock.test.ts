import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import * as actualDb from "#db"

const dialect = new PgDialect()
const executed: SQL[] = []

mock.module("#db", () => ({
  ...actualDb,
  withSystemRlsBypass: async (fn: (tx: { execute: (query: SQL) => Promise<unknown[]> }) => Promise<unknown>) =>
    fn({
      execute: async (query: SQL) => {
        executed.push(query)
        return []
      },
    }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined },
}))

const { canAccessExport } = await import("./access")
const { purgeSessionExportBatch } = await import("./purge")

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

const policy = {
  supportRoleIds: [],
  ownerCanDelete: true,
  adminContentAccess: "full" as const,
  audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
}

const owner = {
  tenantId: "tenant-1",
  userId: "owner-1",
  email: "owner@example.com",
  isAdmin: false,
  roleIds: [],
  departmentId: null,
  departmentAncestry: [],
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
  executed.length = 0
})

afterEach(() => {
  clock.restore()
})

describe("session exports under the test clock", () => {
  test("an export stops being readable once the clock passes its expiry", () => {
    const record = {
      ownerUserId: "owner-1",
      purpose: "share" as const,
      expiresAt: new Date(Date.now() + 2 * HOUR_MS),
      revokedAt: null,
      legalHold: false,
    }
    expect(canAccessExport(owner, record, [], "read_content", policy).allowed).toBe(true)
    clock.setOffset(3 * HOUR_MS)
    expect(canAccessExport(owner, record, [], "read_content", policy).allowed).toBe(false)
  })

  test("the purge measures its grace period from the console clock", async () => {
    clock.setOffset(10 * DAY_MS)
    const floor = Date.now() + 10 * DAY_MS
    await purgeSessionExportBatch(5)
    const query = dialect.sqlToQuery(executed[0] as SQL)
    expect(query.sql).not.toContain("now()")
    const bound = query.params.filter((param) => typeof param === "string").map((param) => Date.parse(String(param)))
    expect(bound.length).toBeGreaterThanOrEqual(2)
    for (const value of bound) expect(value).toBeGreaterThanOrEqual(floor)
  })
})
