import { ApiError } from "@vindcom/platform-core/http/api-error"
import { describe, expect, it, mock } from "bun:test"

mock.module("#db", () => ({ db: () => ({}) }))
mock.module("#lib/server/department-utils.ts", () => ({ getDepartmentById: async () => null }))

const { CreateTokenLimitBody, UpdateTokenLimitBody, normaliseTokenLimit, tokenLimitAuditSnapshot } = await import(
  "./token-limit-input"
)
type Existing = Parameters<typeof normaliseTokenLimit>[1]

const ROLE = "c0000000-0000-4000-8000-000000000003"
const DEPARTMENT = "d0000000-0000-4000-8000-000000000005"

const base = {
  name: "Monthly",
  target: "global" as const,
  period: "monthly" as const,
  limitType: "tokens" as const,
  maxTokens: 1000,
  startsAt: "2026-10-01T00:00:00.000Z",
}

function existing(overrides: Partial<NonNullable<Existing>> = {}): NonNullable<Existing> {
  return {
    id: "e0000000-0000-4000-8000-000000000001",
    tenantId: "a0000000-0000-4000-8000-000000000001",
    name: "Existing",
    target: "role",
    roleId: ROLE,
    departmentId: null,
    period: "monthly",
    limitType: "both",
    maxTokens: 500,
    maxCostMicroCents: 100_000_000,
    startsAt: new Date("2026-10-01T00:00:00.000Z"),
    endsAt: new Date("2026-12-01T00:00:00.000Z"),
    enabled: true,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    ...overrides,
  }
}

function errorOf(run: () => unknown): string {
  try {
    run()
    return ""
  } catch (error) {
    return error instanceof ApiError ? JSON.stringify(error.details ?? {}) : String(error)
  }
}

describe("token limit input", () => {
  it("names the window startsAt and endsAt and refuses the old field names", () => {
    expect(CreateTokenLimitBody.safeParse(base).success).toBe(true)
    const { startsAt, ...withoutStart } = base
    expect(CreateTokenLimitBody.safeParse({ ...withoutStart, startDate: startsAt }).success).toBe(false)
    expect(UpdateTokenLimitBody.safeParse({ endDate: null }).success).toBe(false)
  })

  it("accepts a valid global token limit", () => {
    const limit = normaliseTokenLimit(CreateTokenLimitBody.parse(base), null)
    expect(limit).toMatchObject({ target: "global", roleId: null, maxTokens: 1000, maxCostMicroCents: null })
  })

  it("rejects unknown fields", () => {
    expect(CreateTokenLimitBody.safeParse({ ...base, tenantId: "x" }).success).toBe(false)
  })

  it("requires a role for role limits and a department for department limits", () => {
    expect(errorOf(() => normaliseTokenLimit(CreateTokenLimitBody.parse({ ...base, target: "role" }), null))).toContain(
      "role",
    )
    expect(
      errorOf(() => normaliseTokenLimit(CreateTokenLimitBody.parse({ ...base, target: "department" }), null)),
    ).toContain("department")
  })

  it("requires the maximum that matches the limit type", () => {
    expect(
      errorOf(() => normaliseTokenLimit(CreateTokenLimitBody.parse({ ...base, limitType: "cost" }), null)),
    ).toContain("cost")
    expect(
      errorOf(() =>
        normaliseTokenLimit(CreateTokenLimitBody.parse({ ...base, limitType: "both", maxCostMicroCents: null }), null),
      ),
    ).toContain("cost")
  })

  it("rejects an end date on or before the start date", () => {
    expect(
      errorOf(() => normaliseTokenLimit(CreateTokenLimitBody.parse({ ...base, endsAt: base.startsAt }), null)),
    ).toContain("End date")
  })

  it("clears the end date when null is sent", () => {
    const limit = normaliseTokenLimit(UpdateTokenLimitBody.parse({ endsAt: null }), existing())
    expect(limit.endsAt).toBeNull()
  })

  it("keeps the end date when it is omitted", () => {
    const limit = normaliseTokenLimit(UpdateTokenLimitBody.parse({ name: "Renamed" }), existing())
    expect(limit.endsAt?.toISOString()).toBe("2026-12-01T00:00:00.000Z")
  })

  it("drops the stale target and maximum when the type switches", () => {
    const limit = normaliseTokenLimit(
      UpdateTokenLimitBody.parse({ target: "department", departmentId: DEPARTMENT, limitType: "cost" }),
      existing(),
    )
    expect(limit).toMatchObject({
      roleId: null,
      departmentId: DEPARTMENT,
      maxTokens: null,
      maxCostMicroCents: 100_000_000,
    })
  })

  it("snapshots before/after values for the audit trail", () => {
    expect(tokenLimitAuditSnapshot(existing())).toMatchObject({
      name: "Existing",
      maxCostMicroCents: 100_000_000,
      endsAt: "2026-12-01T00:00:00.000Z",
    })
  })
})
