import { afterEach, describe, expect, it } from "bun:test"
import {
  BUDGET_WARNING_HEADER,
  budgetNoticeText,
  budgetWarningFrom,
  noticeOnce,
  type BudgetNotice,
} from "./budget-notice"
import { fetchSse } from "./sse-fetch"

const HEADER = "soft_limit_reached; scope=department; period=monthly; limit=cost; period_start=2026-11-01T00:00:00.000Z"

const DEPARTMENT: BudgetNotice = {
  scope: "department",
  period: "monthly",
  limit: "cost",
  periodStart: "2026-11-01T00:00:00.000Z",
}

const headers = (value?: string) => {
  const h = new Headers()
  if (value !== undefined) h.set(BUDGET_WARNING_HEADER, value)
  return h
}

describe("budgetWarningFrom", () => {
  it("reads the soft budget the gateway reported", () => {
    expect(budgetWarningFrom(headers(HEADER))).toEqual(DEPARTMENT)
  })

  it("accepts the parameters in any order and ignores ones a newer gateway adds", () => {
    expect(
      budgetWarningFrom(
        headers(
          "soft_limit_reached;period_start=2026-11-01T00:00:00.000Z ;limit=cost; reached_by=me;period=monthly; scope=department",
        ),
      ),
    ).toEqual(DEPARTMENT)
  })

  it("ignores an absent, unknown or malformed header", () => {
    expect(budgetWarningFrom(headers())).toBeNull()
    for (const bad of [
      "",
      "hard_limit_reached; scope=tenant; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
      "soft_limit_reached; scope=project; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
      "soft_limit_reached; scope=tenant; period=weekly; limit=tokens; period_start=2026-11-01T00:00:00Z",
      "soft_limit_reached; scope=tenant; period=daily; limit=seats; period_start=2026-11-01T00:00:00Z",
      "soft_limit_reached; scope=tenant; period=daily; limit=tokens; period_start=soon",
      "soft_limit_reached; scope=tenant; period=daily; limit=tokens",
      "soft_limit_reached; scope=tenant; scope=user; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
      "soft_limit_reached; scope; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
    ]) {
      expect(budgetWarningFrom(headers(bad)), bad).toBeNull()
    }
  })
})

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
    expect(budgetNoticeText({ ...DEPARTMENT, scope: "integration_key" })).toBe(
      "This integration key's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
  })
})

describe("noticeOnce", () => {
  it("shows a notice once per scope, period, limit and period start", () => {
    const first = noticeOnce(new Set(), DEPARTMENT)
    expect(first.show).toBe(true)
    expect(noticeOnce(first.seen, { ...DEPARTMENT, periodStart: "2026-11-01T00:00:00Z" }).show).toBe(false)
    expect(noticeOnce(first.seen, { ...DEPARTMENT, periodStart: "2026-12-01T00:00:00.000Z" }).show).toBe(true)
  })
})

describe("fetchSse budget warning", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("passes the reply header on before the stream", async () => {
    const response = new Response('event: turn.finished\ndata: {"finishReason":"stop"}\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream", [BUDGET_WARNING_HEADER]: HEADER },
    })
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
    const seen: string[] = []
    await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      (event) => seen.push(event.event ?? ""),
      new AbortController().signal,
      {
        terminalEvents: ["turn.finished", "turn.failed"],
        onBudgetWarning: (notice) => seen.push(budgetNoticeText(notice)),
      },
    )
    expect(seen).toEqual([budgetNoticeText(DEPARTMENT), "turn.finished"])
  })
})
