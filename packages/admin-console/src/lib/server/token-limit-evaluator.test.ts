import { describe, expect, it, mock } from "bun:test"
import type { SQL } from "drizzle-orm"

let capturedWheres: SQL[] = []
const usageQuery = {
  select: () => usageQuery,
  from: () => usageQuery,
  where: async (where: SQL) => {
    capturedWheres = [...capturedWheres, where]
    return [{ tokens: "0", cost: "0", unpriced: 0 }]
  },
}
mock.module("#db", () => ({ db: () => usageQuery }))
mock.module("#lib/server/department-utils.ts", () => ({
  resolvePrimaryDepartmentAt: async () => ({ departmentId: DEPARTMENT, costCentre: null, membershipId: null }),
  getDepartmentSubtreeIds: async (_tenantId: string, root: string) =>
    root === PARENT_DEPARTMENT ? [PARENT_DEPARTMENT, DEPARTMENT] : [root],
}))

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "a0000000-0000-4000-8000-0000000000ff"
const USER = "b0000000-0000-4000-8000-000000000002"
const ROLE = "c0000000-0000-4000-8000-000000000003"
const OTHER_ROLE = "c0000000-0000-4000-8000-000000000004"
const DEPARTMENT = "d0000000-0000-4000-8000-000000000005"

const {
  usageScopeFor,
  effectiveUsageWindow,
  evaluateTokenLimits,
  limitAppliesToSubject,
  readLimitUsage,
  toHeartbeatBlockState,
} = await import("./token-limit-evaluator")
const PARENT_DEPARTMENT = "d0000000-0000-4000-8000-000000000010"
type Row = Parameters<typeof limitAppliesToSubject>[0]

const now = new Date("2026-10-06T12:00:00.000Z")
const subject = { tenantId: TENANT, userId: USER, roleIds: [ROLE], departmentId: DEPARTMENT }

function row(overrides: Partial<Row>): Row {
  return {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    name: "Limit",
    target: "global",
    roleId: null,
    departmentId: null,
    period: "monthly",
    limitType: "tokens",
    maxTokens: 1000,
    maxCostMicroCents: null,
    startsAt: new Date("2026-01-01T00:00:00.000Z"),
    endsAt: null,
    enabled: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  }
}

function usage(tokens: number, costMicroCents = 0) {
  return mock(async () => ({ tokens, costMicroCents }))
}

describe("limitAppliesToSubject", () => {
  it("applies global, matching role and matching department limits", () => {
    expect(limitAppliesToSubject(row({}), subject, now)).toBe(true)
    expect(limitAppliesToSubject(row({ target: "role", roleId: ROLE }), subject, now)).toBe(true)
    expect(limitAppliesToSubject(row({ target: "department", departmentId: DEPARTMENT }), subject, now)).toBe(true)
  })

  it("skips other roles, other departments and foreign-tenant rows", () => {
    expect(limitAppliesToSubject(row({ target: "role", roleId: OTHER_ROLE }), subject, now)).toBe(false)
    expect(
      limitAppliesToSubject(
        row({ target: "department", departmentId: "d0000000-0000-4000-8000-000000000099" }),
        subject,
        now,
      ),
    ).toBe(false)
    expect(limitAppliesToSubject(row({ tenantId: FOREIGN_TENANT }), subject, now)).toBe(false)
  })

  it("honours startsAt and endsAt", () => {
    expect(limitAppliesToSubject(row({ startsAt: new Date("2026-10-07T00:00:00.000Z") }), subject, now)).toBe(false)
    expect(limitAppliesToSubject(row({ endsAt: new Date("2026-10-06T11:00:00.000Z") }), subject, now)).toBe(false)
    expect(limitAppliesToSubject(row({ endsAt: new Date("2026-10-07T00:00:00.000Z") }), subject, now)).toBe(true)
  })

  it("applies an ancestor department limit to a member of a child department", () => {
    const childSubject = { ...subject, departmentLineageIds: [PARENT_DEPARTMENT, DEPARTMENT] }
    expect(
      limitAppliesToSubject(row({ target: "department", departmentId: PARENT_DEPARTMENT }), childSubject, now),
    ).toBe(true)
    const parentSubject = { ...subject, departmentId: PARENT_DEPARTMENT, departmentLineageIds: [PARENT_DEPARTMENT] }
    expect(limitAppliesToSubject(row({ target: "department", departmentId: DEPARTMENT }), parentSubject, now)).toBe(
      false,
    )
  })

  it("skips disabled limits", () => {
    expect(limitAppliesToSubject(row({ enabled: false }), subject, now)).toBe(false)
  })
})

describe("usageScopeFor", () => {
  it("reads a department limit's usage across the whole department subtree", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core")
    const scope = await usageScopeFor(row({ target: "department", departmentId: PARENT_DEPARTMENT }), subject)
    const query = new PgDialect().sqlToQuery(scope!)
    expect(query.sql).toContain("department_id")
    expect(query.params).toEqual([PARENT_DEPARTMENT, DEPARTMENT])
  })

  it("reads a user-scoped limit by the subject's user id", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core")
    const query = new PgDialect().sqlToQuery((await usageScopeFor(row({}), subject))!)
    expect(query.params).toEqual([USER])
  })
})

describe("readLimitUsage", () => {
  it("counts every usage event of the subject in the window, whatever the model", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core")
    capturedWheres = []
    await readLimitUsage(row({}), subject, {
      periodStart: "2026-10-01T00:00:00.000Z",
      periodEnd: "2026-11-01T00:00:00.000Z",
    })
    const [eventWhere] = capturedWheres
    const query = new PgDialect().sqlToQuery(eventWhere!)
    expect(query.sql).not.toContain('"token_usage_event"."model"')
    expect(query.params).toContain(TENANT)
  })
})

describe("evaluateTokenLimits", () => {
  it("allows when under every limit and reports the smallest remaining token budget", async () => {
    const result = await evaluateTokenLimits(subject, now, {
      rows: [row({ maxTokens: 1000 }), row({ name: "Small", maxTokens: 500 })],
      readUsage: usage(100),
    })
    expect(result.blocked).toBe(false)
    expect(result.blocking).toBeNull()
    expect(result.remainingTokens).toBe(400)
    expect(result.usageLimits.map((limit) => limit.name)).toEqual(["Limit", "Small"])
  })

  it("blocks a token limit with name, kind tokens and the period end", async () => {
    const result = await evaluateTokenLimits(subject, now, {
      rows: [row({ name: "Monthly tokens", maxTokens: 100 })],
      readUsage: usage(150),
    })
    expect(result.blocking).toMatchObject({
      name: "Monthly tokens",
      kind: "tokens",
      blockedUntil: "2026-11-01T00:00:00.000Z",
    })
    expect(result.blocking?.message).toContain('Token limit "Monthly tokens"')
  })

  it("blocks a cost limit with spend wording and kind cost", async () => {
    const result = await evaluateTokenLimits(subject, now, {
      rows: [row({ name: "Spend", limitType: "cost", maxTokens: null, maxCostMicroCents: 100_000_000 })],
      readUsage: usage(0, 150_000_000),
    })
    expect(result.blocking?.kind).toBe("cost")
    expect(result.blocking?.message).toContain('Spend limit "Spend"')
    expect(result.blocking?.message).toContain("$1.50")
    expect(result.remainingTokens).toBeNull()
  })

  it("uses the limit end date as blockedUntil when it ends before the period", async () => {
    const result = await evaluateTokenLimits(subject, now, {
      rows: [row({ maxTokens: 10, endsAt: new Date("2026-10-20T00:00:00.000Z") })],
      readUsage: usage(10),
    })
    expect(result.blocking?.blockedUntil).toBe("2026-10-20T00:00:00.000Z")
  })

  it("evaluates department limits", async () => {
    const readUsage = usage(5000)
    const result = await evaluateTokenLimits(subject, now, {
      rows: [row({ name: "Dept", target: "department", departmentId: DEPARTMENT, maxTokens: 1000 })],
      readUsage,
    })
    expect(result.blocking?.name).toBe("Dept")
    expect(readUsage).toHaveBeenCalledTimes(1)
  })

  it("reports the latest blockedUntil among exceeded limits", async () => {
    const result = await evaluateTokenLimits(subject, now, {
      rows: [
        row({ name: "Daily", period: "daily", maxTokens: 1 }),
        row({ name: "Monthly", period: "monthly", maxTokens: 1 }),
        row({ name: "Ends soon", period: "monthly", maxTokens: 1, endsAt: new Date("2026-10-10T00:00:00.000Z") }),
      ],
      readUsage: usage(5),
    })
    expect(result.blocking?.name).toBe("Monthly")
    expect(result.blocking?.blockedUntil).toBe("2026-11-01T00:00:00.000Z")
  })

  it("starts the usage window at the later of the period start and the limit start date", async () => {
    const readUsage = mock(async (_limit: Row, _subject: typeof subject, bounds: { periodStart: string }) => {
      expect(bounds.periodStart).toBe("2026-10-04T00:00:00.000Z")
      return { tokens: 0, costMicroCents: 0 }
    })
    await evaluateTokenLimits(subject, now, {
      rows: [row({ startsAt: new Date("2026-10-04T00:00:00.000Z") })],
      readUsage,
    })
    expect(readUsage).toHaveBeenCalledTimes(1)
    const window = { periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z" }
    expect(effectiveUsageWindow({ startsAt: new Date("2026-01-01T00:00:00.000Z") }, window)).toEqual(window)
  })

  it("does not reveal a department's total spend or tokens in the block message", async () => {
    const cost = await evaluateTokenLimits(subject, now, {
      rows: [
        row({
          name: "Dept spend",
          target: "department",
          departmentId: DEPARTMENT,
          limitType: "cost",
          maxTokens: null,
          maxCostMicroCents: 100_000_000,
        }),
      ],
      readUsage: usage(0, 987_654_321),
    })
    expect(cost.blocking?.message).toContain('Department spend limit "Dept spend" reached.')
    expect(cost.blocking?.message).not.toContain("$")
    const tokens = await evaluateTokenLimits(subject, now, {
      rows: [row({ name: "Dept tokens", target: "department", departmentId: DEPARTMENT, maxTokens: 1000 })],
      readUsage: usage(123_456),
    })
    expect(tokens.blocking?.message).not.toContain("123,456")
    expect(tokens.blocking?.message).toContain("Department token limit")
  })

  it("maps to the heartbeat block shape", async () => {
    const evaluation = await evaluateTokenLimits(subject, now, {
      rows: [row({ name: "Daily", period: "daily", maxTokens: 1 })],
      readUsage: usage(1),
    })
    const state = toHeartbeatBlockState(evaluation)
    expect(state.blocked).toBe(true)
    expect(state.blockedUntil).toBe("2026-10-07T00:00:00.000Z")
    expect(state).not.toHaveProperty("blockedReason")
  })
})
