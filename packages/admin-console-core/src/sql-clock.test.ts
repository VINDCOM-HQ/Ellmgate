import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import { sqlNow } from "./sql-clock"
import { startTestClock, type TestClockHarness } from "./clock.test-support"

const dialect = new PgDialect()
const DAY_MS = 86_400_000

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
})

afterEach(() => {
  clock.restore()
})

describe("sqlNow", () => {
  it("binds the console clock as a timestamptz parameter rather than the database clock", () => {
    clock.setOffset(3 * DAY_MS)
    const floor = Date.now() + 3 * DAY_MS
    const query = dialect.sqlToQuery(sqlNow())
    expect(query.sql).toBe("$1::timestamptz")
    expect(query.sql).not.toContain("now()")
    const [bound] = query.params
    expect(typeof bound).toBe("string")
    expect(Date.parse(String(bound))).toBeGreaterThanOrEqual(floor)
  })

  it("reads the clock each time it is built", () => {
    const first = Date.parse(String(dialect.sqlToQuery(sqlNow()).params[0]))
    clock.setOffset(DAY_MS)
    const second = Date.parse(String(dialect.sqlToQuery(sqlNow()).params[0]))
    expect(second - first).toBeGreaterThanOrEqual(DAY_MS)
  })
})
