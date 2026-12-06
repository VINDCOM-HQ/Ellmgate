import { afterEach, describe, it, expect, mock } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { INTEGRATION_AGENT_TYPE } from "./integration-service-user"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const dialect = new PgDialect()
const captured: { projection?: Record<string, SQL.Aliased>; condition?: SQL } = {}

mock.module("#db", () => ({
  db: () => ({
    select: (projection: Record<string, SQL.Aliased>) => {
      captured.projection = projection
      return {
        from: () => ({
          where: async (condition: SQL) => {
            captured.condition = condition
            return [{ count: "3" }]
          },
        }),
      }
    },
  }),
}))

const { countActiveSeats } = await import("./license-enforcement")
const shared = await import("./license-seats")

describe("countActiveSeats", () => {
  it("is the one shared seat counter", () => {
    expect(countActiveSeats).toBe(shared.countActiveSeats)
  })

  it("counts distinct users, excluding integrations and revoked devices", async () => {
    expect(await countActiveSeats(TENANT)).toBe(3)
    const aliased = captured.projection?.count
    if (!aliased) throw new Error("no projection captured")
    const projected = dialect.sqlToQuery(aliased.sql)
    expect(projected.sql).toContain('COUNT(DISTINCT "agent_registration"."user_id")')
    const filter = dialect.sqlToQuery(captured.condition as SQL)
    expect(filter.sql).toContain('"agent_registration"."agent_type" <> $')
    expect(filter.sql).toContain('"agent_registration"."revoked_at" is null')
    expect(filter.sql).toContain('"agent_registration"."last_heartbeat_at" >= $')
    expect(filter.sql).not.toContain("NOW()")
    expect(filter.params.slice(0, 2)).toEqual([TENANT, INTEGRATION_AGENT_TYPE])
  })
})

describe("seat activity window", () => {
  let clock: TestClockHarness | undefined

  afterEach(() => {
    clock?.restore()
    clock = undefined
  })

  it("counts a device as active for 48 hours of the console clock, so a moved clock ages seats", async () => {
    clock = startTestClock()
    clock.setOffset(5 * 86_400_000)
    const before = Date.now()
    await countActiveSeats(TENANT)
    const after = Date.now()
    const cutoff = dialect.sqlToQuery(captured.condition as SQL).params.at(-1)
    const cutoffMs = new Date(String(cutoff)).getTime()
    expect(cutoffMs).toBeGreaterThanOrEqual(before + 3 * 86_400_000)
    expect(cutoffMs).toBeLessThanOrEqual(after + 3 * 86_400_000)
  })
})
