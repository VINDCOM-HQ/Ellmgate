import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import { CredentialStateStore } from "./credential-state-store"

const dialect = new PgDialect()
const DAY_MS = 86_400_000

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
})

afterEach(() => {
  clock.restore()
})

describe("credential epoch bump under the test clock", () => {
  it("stamps tokens-valid-after from the console clock, rounded up to a whole second", () => {
    clock.setOffset(DAY_MS)
    const before = Date.now() + DAY_MS
    const query = dialect.sqlToQuery(CredentialStateStore.bump().tokensValidAfter as SQL)
    expect(query.sql).not.toContain("now()")
    const stamped = Date.parse(String(query.params[0]))
    expect(stamped % 1000).toBe(0)
    expect(stamped).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000)
    expect(stamped).toBeLessThanOrEqual(Date.now() + DAY_MS + 1000)
  })
})
