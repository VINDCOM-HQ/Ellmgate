import { beforeEach, describe, expect, mock, test } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const executed: SQL[] = []
let attemptQueue: number[] = []

mock.module("#db", () => ({
  db: () => ({
    execute: async (query: SQL) => {
      executed.push(query)
      const next = attemptQueue.shift()
      return next === undefined ? [] : [{ attempts: next }]
    },
  }),
}))

const sampling = await import("./audit-auth-failure-sampling")
const dialect = new PgDialect()
const TENANT = "a0000000-0000-4000-8000-000000000001"

describe("unauthenticated 401 sampling", () => {
  beforeEach(() => {
    executed.length = 0
    attemptQueue = []
  })

  test("aligns windows to fixed five minute buckets", () => {
    const start = sampling.authFailureWindowStart(new Date("2026-10-08T10:07:42.123Z"))
    expect(start.toISOString()).toBe("2026-10-08T10:05:00.000Z")
  })

  test("collapses identifiers so path spraying cannot defeat aggregation", () => {
    expect(sampling.normaliseAuthFailurePath("/api/v1/users/11111111-1111-4111-8111-111111111111")).toBe(
      "/api/v1/users/:id",
    )
    expect(sampling.normaliseAuthFailurePath("/api/v1/agents/12345/config")).toBe("/api/v1/agents/:id/config")
    expect(sampling.normaliseAuthFailurePath("/api/v1/x/abcd1234efgh5678ijkl")).toBe("/api/v1/x/:id")
    expect(sampling.normaliseAuthFailurePath("/api/v1/models")).toBe("/api/v1/models")
  })

  test("never lets a caller claim the tenant-wide counter key", () => {
    expect(sampling.normaliseAuthFailureIp("*")).toBe("unknown")
    expect(sampling.normaliseAuthFailureIp("  ")).toBe("unknown")
    expect(sampling.normaliseAuthFailureIp("203.0.113.10")).toBe("203.0.113.10")
  })

  test("records the first samples per source and per tenant, then suppresses", () => {
    expect(sampling.shouldRecordSample(1, 1)).toBe(true)
    expect(sampling.shouldRecordSample(sampling.AUTH_FAILURE_SAMPLE_PER_SOURCE, 10)).toBe(true)
    expect(sampling.shouldRecordSample(sampling.AUTH_FAILURE_SAMPLE_PER_SOURCE + 1, 10)).toBe(false)
    expect(sampling.shouldRecordSample(1, sampling.AUTH_FAILURE_SAMPLE_PER_TENANT + 1)).toBe(false)
  })

  test("writes a sample while under the cap without bumping the suppressed counter", async () => {
    attemptQueue = [3, 2]
    const decision = await sampling.recordUnauthenticatedFailure({
      tenantId: TENANT,
      ip: "203.0.113.10",
      pathname: "/api/v1/models",
      now: new Date("2026-10-08T10:07:00Z"),
    })
    expect(decision).toEqual({ record: true, attempts: 2 })
    expect(executed).toHaveLength(2)
    const tenantWide = dialect.sqlToQuery(executed[0]!)
    expect(tenantWide.params).toContain("*")
    expect(tenantWide.sql.toLowerCase()).toContain("on conflict")
  })

  test("suppresses past the per-source cap and counts the suppression", async () => {
    attemptQueue = [50, sampling.AUTH_FAILURE_SAMPLE_PER_SOURCE + 1]
    const decision = await sampling.recordUnauthenticatedFailure({
      tenantId: TENANT,
      ip: "203.0.113.10",
      pathname: "/api/v1/models",
    })
    expect(decision.record).toBe(false)
    expect(executed).toHaveLength(3)
    expect(dialect.sqlToQuery(executed[2]!).sql.toLowerCase()).toContain("suppressed")
  })

  test("summarises closed windows into one aggregate audit row each", () => {
    const query = dialect.sqlToQuery(sampling.summariseWindowsSql(new Date("2026-10-08T10:20:00Z"), 10))
    expect(query.sql.toLowerCase()).toContain("for update skip locked")
    expect(query.sql.toLowerCase()).toContain('insert into "audit_trail"')
    expect(query.params).toContain(sampling.AUTH_FAILURE_AGGREGATE_ACTION)
    expect(query.params).toContain("2026-10-08T10:15:00.000Z")
  })

  test("records the aggregate against the system actor with the sampler as subject, never the tenant id", () => {
    const query = dialect.sqlToQuery(sampling.summariseWindowsSql(new Date("2026-10-08T10:20:00Z"), 10))
    expect(query.sql.toLowerCase()).not.toContain("due.tenant_id, due.tenant_id")
    expect(query.params).toContain("00000000-0000-0000-0000-000000000000")
    expect(query.params).toContain("auth-failure-sampling")
  })

  test("prunes only summarised windows older than a day", () => {
    const query = dialect.sqlToQuery(sampling.pruneWindowsSql(new Date("2026-10-08T10:00:00Z")))
    expect(query.sql.toLowerCase()).toContain("summarised_at is not null")
    expect(query.params).toEqual(["2026-10-07T10:00:00.000Z"])
  })
})
