import { describe, expect, it } from "bun:test"
import {
  budgetPeriodStart,
  byScopePrecedence,
  hardEstimateRefusal,
  judgePolicy,
  policiesRequireOutputBound,
  type BudgetPolicyRow,
  type BudgetUsage,
} from "./gateway-budget-scope"

const NOW = new Date("2026-11-28T10:30:00Z")

function policy(overrides: Partial<BudgetPolicyRow> = {}): BudgetPolicyRow {
  return {
    id: crypto.randomUUID(),
    tenantId: crypto.randomUUID(),
    integrationAccessKeyId: null,
    userId: null,
    roleId: null,
    departmentId: null,
    scopeType: "tenant",
    provider: null,
    model: null,
    periodType: "daily",
    requestLimit: null,
    tokenLimit: null,
    estimatedCostLimitMicroCents: null,
    hardLimitEnabled: true,
    enabled: true,
    policyVersion: "budget-hierarchy-v1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function usage(overrides: Partial<BudgetUsage> = {}): BudgetUsage {
  return { requests: 0, tokens: 0, costs: 0, unknownTokens: 0, unknownCosts: 0, ...overrides }
}

describe("budget periods", () => {
  it("starts daily periods at UTC midnight and monthly periods on the first", () => {
    expect(budgetPeriodStart("daily", NOW).toISOString()).toBe("2026-11-28T00:00:00.000Z")
    expect(budgetPeriodStart("monthly", NOW).toISOString()).toBe("2026-11-01T00:00:00.000Z")
  })
})

describe("hard budgets", () => {
  it("refuse the request that would exceed a request, token or cost limit", () => {
    expect(judgePolicy(policy({ requestLimit: 2 }), usage({ requests: 2 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "refuse",
      reason: "budget_exceeded",
    })
    expect(judgePolicy(policy({ tokenLimit: 100 }), usage({ tokens: 90 }), { tokens: 11, cost: 1 })).toEqual({
      kind: "refuse",
      reason: "budget_exceeded",
    })
    expect(
      judgePolicy(policy({ estimatedCostLimitMicroCents: 50 }), usage({ costs: 40 }), { tokens: 1, cost: 11 }),
    ).toEqual({ kind: "refuse", reason: "budget_exceeded" })
  })

  it("admit a request that lands exactly on the limit", () => {
    expect(judgePolicy(policy({ requestLimit: 2 }), usage({ requests: 1 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "within",
    })
  })

  it("refuse when earlier usage is unknown for a token or cost limit", () => {
    expect(judgePolicy(policy({ tokenLimit: 100 }), usage({ unknownTokens: 1 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "refuse",
      reason: "insufficient_token_estimate",
    })
    expect(
      judgePolicy(policy({ estimatedCostLimitMicroCents: 100 }), usage({ unknownCosts: 1 }), { tokens: 1, cost: 1 }),
    ).toEqual({ kind: "refuse", reason: "insufficient_cost_estimate" })
  })

  it("need a bounded estimate only for hard token and cost limits", () => {
    expect(hardEstimateRefusal([policy({ tokenLimit: 10 })], { tokens: null, cost: 1 })).toBe(
      "insufficient_token_estimate",
    )
    expect(hardEstimateRefusal([policy({ estimatedCostLimitMicroCents: 10 })], { tokens: 1, cost: null })).toBe(
      "insufficient_cost_estimate",
    )
    expect(
      hardEstimateRefusal([policy({ tokenLimit: 10, hardLimitEnabled: false })], { tokens: null, cost: null }),
    ).toBeNull()
    expect(policiesRequireOutputBound([policy({ tokenLimit: 10, hardLimitEnabled: false })])).toBe(false)
    expect(policiesRequireOutputBound([policy({ tokenLimit: 10 })])).toBe(true)
    expect(policiesRequireOutputBound([policy({ requestLimit: 10 })])).toBe(false)
  })
})

describe("soft budgets", () => {
  const soft = { hardLimitEnabled: false }

  it("never refuse and report the limit the request reaches", () => {
    expect(judgePolicy(policy({ ...soft, requestLimit: 2 }), usage({ requests: 5 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "soft_reached",
      limitKind: "requests",
    })
    expect(judgePolicy(policy({ ...soft, requestLimit: 2 }), usage({ requests: 1 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "soft_reached",
      limitKind: "requests",
    })
    expect(judgePolicy(policy({ ...soft, tokenLimit: 100 }), usage({ tokens: 95 }), { tokens: 5, cost: 1 })).toEqual({
      kind: "soft_reached",
      limitKind: "tokens",
    })
    expect(
      judgePolicy(policy({ ...soft, estimatedCostLimitMicroCents: 10 }), usage({ costs: 9 }), { tokens: 1, cost: 1 }),
    ).toEqual({ kind: "soft_reached", limitKind: "cost" })
  })

  it("stay quiet below the limit or when the estimate is unknown", () => {
    expect(judgePolicy(policy({ ...soft, requestLimit: 3 }), usage({ requests: 1 }), { tokens: 1, cost: 1 })).toEqual({
      kind: "within",
    })
    expect(judgePolicy(policy({ ...soft, tokenLimit: 10 }), usage({ tokens: 50 }), { tokens: null, cost: 1 })).toEqual({
      kind: "within",
    })
    expect(
      judgePolicy(policy({ ...soft, tokenLimit: 10 }), usage({ tokens: 50, unknownTokens: 1 }), { tokens: 1, cost: 1 }),
    ).toEqual({ kind: "within" })
  })
})

describe("scope precedence", () => {
  it("orders the most specific scope first", () => {
    const ordered = byScopePrecedence([
      policy({ scopeType: "tenant" }),
      policy({ scopeType: "department" }),
      policy({ scopeType: "user" }),
      policy({ scopeType: "role" }),
      policy({ scopeType: "integration_key" }),
    ]).map((row) => row.scopeType)
    expect(ordered).toEqual(["user", "integration_key", "role", "department", "tenant"])
  })
})
