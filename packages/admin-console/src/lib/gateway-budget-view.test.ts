import { describe, expect, it } from "bun:test"
import {
  budgetMeters,
  budgetModelScope,
  budgetPeriodLabel,
  budgetRow,
  budgetStatus,
  filterBudgetRows,
  type BudgetRowSource,
} from "./gateway-budget-view"

function budget(overrides: Partial<BudgetRowSource> = {}): BudgetRowSource {
  return {
    id: "c0000000-0000-4000-8000-000000000001",
    periodType: "daily",
    provider: null,
    model: null,
    integrationAccessKeyId: null,
    requestLimit: 100,
    tokenLimit: null,
    estimatedCostLimitMicroCents: null,
    enabled: true,
    hardLimitEnabled: true,
    softLimitReachedAt: null,
    usage: { requests: 10, tokens: 0, costMicroCents: 0 },
    ...overrides,
  }
}

describe("budget meters", () => {
  it("shows one meter per limit that is set, with used against the limit", () => {
    const meters = budgetMeters(
      budget({
        tokenLimit: 2_000_000,
        estimatedCostLimitMicroCents: 500_000_000,
        usage: { requests: 85, tokens: 1_000_000, costMicroCents: 600_000_000 },
      }),
    )
    expect(meters.map((meter) => [meter.kind, meter.used, meter.limit, meter.percent, meter.fill, meter.tone])).toEqual([
      ["requests", "85", "100", 85, 85, "near"],
      ["tokens", "1.0M", "2.0M", 50, 50, "ok"],
      ["cost", "$6.00", "$5.00", 120, 100, "over"],
    ])
  })

  it("keeps the limit without a bar when this period's usage is unknown", () => {
    const [meter] = budgetMeters(budget({ usage: null }))
    expect(meter).toMatchObject({ used: null, limit: "100", percent: null, fill: 0, tone: "ok" })
  })
})

describe("budget status", () => {
  it("puts a disabled budget first, whatever its usage", () => {
    expect(budgetStatus(budget({ enabled: false, usage: { requests: 500, tokens: 0, costMicroCents: 0 } })).label).toBe("Disabled")
  })

  it("says a hard budget that is used up refuses requests", () => {
    const status = budgetStatus(budget({ usage: { requests: 100, tokens: 0, costMicroCents: 0 } }))
    expect(status).toMatchObject({ label: "Limit reached", tone: "red" })
  })

  it("marks a soft budget reached in this period, and one over without a recorded warning", () => {
    expect(budgetStatus(budget({ hardLimitEnabled: false, softLimitReachedAt: "2026-12-01T10:00:00.000Z" }))).toMatchObject({
      label: "Soft limit reached",
      tone: "amber",
    })
    expect(
      budgetStatus(budget({ hardLimitEnabled: false, usage: { requests: 150, tokens: 0, costMicroCents: 0 } })).label,
    ).toBe("Over soft limit")
  })

  it("warns near the limit and is otherwise active", () => {
    expect(budgetStatus(budget({ usage: { requests: 80, tokens: 0, costMicroCents: 0 } })).label).toBe("Near limit")
    expect(budgetStatus(budget()).label).toBe("Active")
  })
})

describe("budget labels and filters", () => {
  it("names the model scope only when one is set", () => {
    expect(budgetModelScope({ provider: null, model: null })).toBeNull()
    expect(budgetModelScope({ provider: "openai", model: null })).toBe("openai / any model")
    expect(budgetPeriodLabel("monthly")).toBe("Monthly")
    expect(budgetPeriodLabel("daily")).toBe("Daily")
  })

  it("filters by search, status and integration key", () => {
    const key = "d0000000-0000-4000-8000-000000000004"
    const rows = [
      budgetRow(budget({ id: "a" }), "Everyone"),
      budgetRow(budget({ id: "b", enabled: false }), "Role: Finance"),
      budgetRow(budget({ id: "c", integrationAccessKeyId: key, usage: { requests: 99, tokens: 0, costMicroCents: 0 } }), "Integration key: CI"),
    ]
    const ids = (filters: Parameters<typeof filterBudgetRows>[1]) => filterBudgetRows(rows, filters).map((row) => row.policy.id)
    expect(ids({ query: "", status: "", integrationKeyId: null })).toEqual(["a", "b", "c"])
    expect(ids({ query: "finance", status: "", integrationKeyId: null })).toEqual(["b"])
    expect(ids({ query: "", status: "disabled", integrationKeyId: null })).toEqual(["b"])
    expect(ids({ query: "", status: "attention", integrationKeyId: null })).toEqual(["c"])
    expect(ids({ query: "", status: "active", integrationKeyId: null })).toEqual(["a", "c"])
    expect(ids({ query: "", status: "", integrationKeyId: key })).toEqual(["c"])
  })
})
