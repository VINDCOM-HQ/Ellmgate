import { describe, it, expect } from "bun:test"
import { parseUsageApiPayload, usageTableColumnCount } from "./usage-metrics"

it("preserves pricing uncertainty and counts cache writes once", async () => {
  const { totalTokensFromRow } = await import("./usage-metrics")
  const payload = parseUsageApiPayload({
    data: {
      rows: [],
      total: {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 40,
        cacheWriteTokens: 30,
        reasoningTokens: 10,
        unpricedRequestCount: 2,
        estimatedRequestCount: 3,
      },
    },
  })
  expect(payload.total.unpricedRequestCount).toBe(2)
  expect(payload.total.estimatedRequestCount).toBe(3)
  expect(totalTokensFromRow(payload.total)).toBe(150)
})

const { resolveUsageApiGroupBy: resolveUsageApiGroupByFor } = await import("./usage-metrics")

describe("usage-metrics department support", () => {
  it("counts department table columns", () => {
    expect(usageTableColumnCount("department")).toBe(10)
  })

  it("counts day_model table columns including model and provider", () => {
    expect(usageTableColumnCount("day_model")).toBe(10)
    expect(usageTableColumnCount("model")).toBe(9)
    expect(usageTableColumnCount("day")).toBe(8)
  })

  it("maps day UI grouping to day_model API grouping", async () => {
    const { resolveUsageApiGroupBy } = await import("./usage-metrics")
    expect(resolveUsageApiGroupBy("day")).toBe("day_model")
    expect(resolveUsageApiGroupBy("model")).toBe("model")
  })

  it("parses persona rows and keeps the unattributed row as a null persona", () => {
    expect(usageTableColumnCount("persona")).toBe(8)
    expect(resolveUsageApiGroupByFor("persona")).toBe("persona")
    const payload = parseUsageApiPayload({
      data: {
        rows: [
          { personaName: "reviewer", inputTokens: 10, costMicroCents: 170, requestCount: 3 },
          { personaName: null, inputTokens: 90, costMicroCents: 1027, requestCount: 4 },
        ],
        total: { inputTokens: 100, costMicroCents: 1197, requestCount: 7 },
        activeModelCount: 1,
      },
    })
    expect(payload.rows.map((row) => row.personaName)).toEqual(["reviewer", null])
  })

  it("parses department grouped usage rows", () => {
    const payload = parseUsageApiPayload({
      data: {
        rows: [
          {
            departmentId: "b0000000-0000-1000-8000-000000000002",
            departmentName: "Engineering",
            departmentCode: "ENG",
            costCentre: "CC-100",
            inputTokens: 100,
            outputTokens: 50,
            costMicroCents: 1_000_000,
            requestCount: 3,
          },
        ],
        total: { inputTokens: 100, outputTokens: 50, costMicroCents: 1_000_000, requestCount: 3 },
        activeModelCount: 1,
      },
    })

    expect(payload.rows[0]?.departmentName).toBe("Engineering")
    expect(payload.rows[0]?.costCentre).toBe("CC-100")
    expect(payload.rows[0]?.inputTokens).toBe(100)
    expect(payload.activeModelCount).toBe(1)
  })

  it("renders exactly the department rows the department-scoped usage API returned", () => {
    const scopedRows = [
      { departmentId: "b0000000-0000-1000-8000-000000000002", departmentName: "Engineering", departmentCode: "ENG" },
      { departmentId: "b0000000-0000-1000-8000-000000000003", departmentName: "Platform", departmentCode: "PLT" },
    ].map((row) => ({ ...row, costCentre: "CC-100", inputTokens: 10, outputTokens: 5, requestCount: 1 }))

    const payload = parseUsageApiPayload({
      data: { rows: scopedRows, total: { inputTokens: 20, outputTokens: 10, requestCount: 2 }, activeModelCount: 1 },
    })

    expect(payload.rows.map((row) => row.departmentName)).toEqual(["Engineering", "Platform"])
    expect(payload.rows.map((row) => row.departmentCode)).toEqual(["ENG", "PLT"])
    expect(payload.total.inputTokens).toBe(20)
  })

  it("reads nothing from a body that is not a usage report envelope", () => {
    const payload = parseUsageApiPayload({ rows: [{ inputTokens: 5 }], total: { inputTokens: 5 } })
    expect(payload.rows).toEqual([])
    expect(payload.total.inputTokens).toBe(0)
  })
})

describe("currentMonthRange", () => {
  it("uses the UTC calendar month at a month boundary in any local timezone", async () => {
    const { currentMonthRange } = await import("./usage-metrics")
    expect(currentMonthRange(new Date("2026-10-31T23:30:00.000Z"))).toEqual({ from: "2026-10-01", to: "2026-10-31" })
    expect(currentMonthRange(new Date("2026-11-01T00:15:00.000Z"))).toEqual({ from: "2026-11-01", to: "2026-11-01" })
  })
})

describe("usage-metrics reads camelCase only", () => {
  it("ignores snake_case fields instead of guessing", () => {
    const payload = parseUsageApiPayload({
      data: {
        rows: [{ user_id: "u1", userId: "u2", input_tokens: 7, inputTokens: 3 }],
        total: { input_tokens: 9, inputTokens: 3 },
        activeModelCount: 1,
      },
    })
    expect(payload.rows[0]?.userId).toBe("u2")
    expect(payload.rows[0]?.inputTokens).toBe(3)
    expect(payload.total.inputTokens).toBe(3)
  })
})
