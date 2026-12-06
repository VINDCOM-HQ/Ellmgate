import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"

mock.module("#db", () => ({ db: () => ({}) }))
mock.module("#lib/server/department-utils.ts", () => ({
  resolvePrimaryDepartmentAt: async () => null,
  getDepartmentSubtreeIds: async (_tenantId: string, root: string) => [root],
}))

const { evaluateTokenLimits, limitAppliesToSubject } = await import("./token-limit-evaluator")

type Row = Parameters<typeof limitAppliesToSubject>[0]
type Window = { readonly periodStart: string; readonly periodEnd: string }

const DAY_MS = 86_400_000
const TENANT = "a0000000-0000-4000-8000-000000000001"
const subject = { tenantId: TENANT, userId: "user-1", roleIds: [], departmentId: null, departmentLineageIds: [] }

function dailyLimit(overrides: Partial<Row> = {}): Row {
  return {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    name: "Daily tokens",
    target: "global",
    roleId: null,
    departmentId: null,
    period: "daily",
    limitType: "tokens",
    maxTokens: 100,
    maxCostMicroCents: null,
    startsAt: new Date(Date.now() - 30 * DAY_MS),
    endsAt: null,
    enabled: true,
    createdAt: new Date(Date.now() - 30 * DAY_MS),
    updatedAt: new Date(Date.now() - 30 * DAY_MS),
    ...overrides,
  }
}

function usageRecordedAt(at: number, tokens: number) {
  return async (_limit: Row, _subject: typeof subject, window: Window) => {
    const inside = Date.parse(window.periodStart) <= at && at < Date.parse(window.periodEnd)
    return { tokens: inside ? tokens : 0, costMicroCents: 0, unpricedRequests: 0 }
  }
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
})

afterEach(() => {
  clock.restore()
})

describe("token limits under the test clock", () => {
  it("a daily limit that blocks today clears once the clock moves into the next period", async () => {
    const readUsage = usageRecordedAt(Date.now(), 150)
    const today = await evaluateTokenLimits(subject, undefined, { rows: [dailyLimit()], readUsage })
    expect(today.blocked).toBe(true)
    clock.setOffset(2 * DAY_MS)
    const later = await evaluateTokenLimits(subject, undefined, { rows: [dailyLimit()], readUsage })
    expect(later.blocked).toBe(false)
  })

  it("a limit stops applying once the clock passes its end date", async () => {
    const rows = [dailyLimit({ period: "monthly", endsAt: new Date(Date.now() + DAY_MS) })]
    const readUsage = async () => ({ tokens: 150, costMicroCents: 0, unpricedRequests: 0 })
    expect((await evaluateTokenLimits(subject, undefined, { rows, readUsage })).blocked).toBe(true)
    clock.setOffset(2 * DAY_MS)
    const later = await evaluateTokenLimits(subject, undefined, { rows, readUsage })
    expect(later.blocked).toBe(false)
    expect(later.usageLimits).toEqual([])
  })
})
