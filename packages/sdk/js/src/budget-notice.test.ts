import { describe, expect, it } from "bun:test"
import { budgetNoticeKey, budgetNoticeText, noticeOnce, type BudgetNotice } from "./budget-notice.js"

const DEPARTMENT: BudgetNotice = {
  scope: "department",
  period: "monthly",
  limit: "cost",
  periodStart: "2026-11-01T00:00:00.000Z",
}

describe("budgetNoticeText", () => {
  it("names who the budget belongs to, its period and its limit", () => {
    expect(budgetNoticeText(DEPARTMENT)).toBe(
      "Your department's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(budgetNoticeText({ ...DEPARTMENT, scope: "tenant", period: "daily", limit: "tokens" })).toBe(
      "Your organisation's daily token budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(budgetNoticeText({ ...DEPARTMENT, scope: "user", limit: "requests" })).toBe(
      "Your monthly request budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(budgetNoticeText({ ...DEPARTMENT, scope: "role" })).toBe(
      "Your role's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(budgetNoticeText({ ...DEPARTMENT, scope: "integration_key" })).toBe(
      "This integration key's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
  })

  it("never uses an em or en dash", () => {
    for (const scope of ["tenant", "integration_key", "user", "role", "department"] as const) {
      expect(budgetNoticeText({ ...DEPARTMENT, scope })).not.toMatch(/[–—]/)
    }
  })
})

describe("noticeOnce", () => {
  it("shows a notice once per scope, period, limit and period start", () => {
    const first = noticeOnce(new Set(), DEPARTMENT)
    expect(first.show).toBe(true)
    const again = noticeOnce(first.seen, { ...DEPARTMENT })
    expect(again.show).toBe(false)
    expect(again.seen).toBe(first.seen)
    const nextPeriod = noticeOnce(again.seen, { ...DEPARTMENT, periodStart: "2026-12-01T00:00:00.000Z" })
    expect(nextPeriod.show).toBe(true)
    const otherLimit = noticeOnce(nextPeriod.seen, { ...DEPARTMENT, limit: "tokens" })
    expect(otherLimit.show).toBe(true)
    expect(otherLimit.seen.size).toBe(3)
  })

  it("never changes the set it was given", () => {
    const seen: ReadonlySet<string> = new Set()
    noticeOnce(seen, DEPARTMENT)
    expect(seen.size).toBe(0)
  })

  it("treats the same instant written two ways as one period", () => {
    expect(budgetNoticeKey(DEPARTMENT)).toBe(budgetNoticeKey({ ...DEPARTMENT, periodStart: "2026-11-01T00:00:00Z" }))
  })
})
