import { describe, expect, it } from "bun:test"
import { PgDialect, bigint, pgTable, text } from "drizzle-orm/pg-core"
import { sumAsBigint, toSafeNumber } from "./observability-sql"

const usage = pgTable("usage_fixture", {
  sessionId: text("session_id").notNull(),
  costMicroCents: bigint("cost_micro_cents", { mode: "number" }).notNull(),
})

const THIRTY_USD_MICRO_CENTS = 3_000_000_000
const INT4_MAX = 2_147_483_647

describe("sumAsBigint", () => {
  it("casts the sum to bigint, never int", () => {
    const rendered = new PgDialect().sqlToQuery(sumAsBigint(usage.costMicroCents)).sql
    expect(rendered).toContain("::bigint")
    expect(rendered).not.toContain("::int ")
    expect(rendered.endsWith("::int")).toBe(false)
  })

  it("decodes a $30 session sum returned as a bigint string without overflow", () => {
    expect(THIRTY_USD_MICRO_CENTS).toBeGreaterThan(INT4_MAX)
    const decoded = sumAsBigint(usage.costMicroCents).decoder.mapFromDriverValue(String(THIRTY_USD_MICRO_CENTS))
    expect(decoded).toBe(THIRTY_USD_MICRO_CENTS)
  })

  it("maps driver values safely", () => {
    expect(toSafeNumber("42")).toBe(42)
    expect(toSafeNumber(7)).toBe(7)
    expect(toSafeNumber(9n)).toBe(9)
    expect(toSafeNumber(null)).toBe(0)
    expect(toSafeNumber("not-a-number")).toBe(0)
  })
})

const liveDatabaseUrl = process.env.OBSERVABILITY_TEST_DATABASE_URL

describe.skipIf(!liveDatabaseUrl)("sumAsBigint against Postgres", () => {
  it("sums a $30 session past the int4 ceiling", async () => {
    const { default: postgres } = await import("postgres")
    const { drizzle } = await import("drizzle-orm/postgres-js")
    const client = postgres(liveDatabaseUrl ?? "", { max: 1 })
    try {
      await client`CREATE TEMP TABLE usage_fixture (session_id text NOT NULL, cost_micro_cents bigint NOT NULL)`
      await client`INSERT INTO usage_fixture VALUES ('s-30', 1500000000), ('s-30', 1500000000)`
      const [row] = await drizzle(client)
        .select({ cost: sumAsBigint(usage.costMicroCents).as("cost") })
        .from(usage)
        .groupBy(usage.sessionId)
      expect(row?.cost).toBe(THIRTY_USD_MICRO_CENTS)
    } finally {
      await client.end()
    }
  })
})
