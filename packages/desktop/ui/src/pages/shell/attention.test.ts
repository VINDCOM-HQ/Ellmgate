import { describe, expect, test } from "bun:test"
import {
  alertKey,
  attachmentsOmittedDescription,
  attentionCopy,
  attentionKindOf,
  isSecurityNotice,
  isWatchingSession,
  budgetNoticeDescription,
  securityNoticeDescription,
  securityNoticeTitle,
  withinCooldown,
} from "./attention"
import { dict as en } from "@/i18n/en"

describe("attention events", () => {
  test("classifies permission and question requests only", () => {
    expect(attentionKindOf("approval.requested")).toBe("permission")
    expect(attentionKindOf("question.requested")).toBe("question")
    expect(attentionKindOf("session.changed")).toBeUndefined()
    expect(attentionKindOf(undefined)).toBeUndefined()
  })

  test("picks copy and icon per kind", () => {
    expect(attentionCopy("permission").icon).toBe("checklist")
    expect(attentionCopy("question").title).toBe("attention.ask.title")
  })

  test("builds a stable per-session key", () => {
    expect(alertKey("/repo", "sn_1")).toBe("/repo:sn_1")
  })

  test("recognises security notices and their titles", () => {
    expect(isSecurityNotice("session.dlp.redacted")).toBe(true)
    expect(isSecurityNotice("session.secret.detected")).toBe(true)
    expect(isSecurityNotice("worktree.created")).toBe(false)
    expect(securityNoticeTitle("session.dlp.redacted")).toBe("attention.redacted")
    expect(securityNoticeTitle("session.secret.detected")).toBe("attention.secretFound")
  })
})

describe("isWatchingSession", () => {
  const view = { currentDir: "/repo", currentSession: "sn_1" }

  test("matches the open session or one of its children", () => {
    expect(isWatchingSession({ directory: "/repo", sessionId: "sn_1" }, view)).toBe(true)
    expect(isWatchingSession({ directory: "/repo", sessionId: "sn_2", parentId: "sn_1" }, view)).toBe(true)
  })

  test("ignores other directories and unrelated sessions", () => {
    expect(isWatchingSession({ directory: "/other", sessionId: "sn_1" }, view)).toBe(false)
    expect(isWatchingSession({ directory: "/repo", sessionId: "sn_3", parentId: "sn_9" }, view)).toBe(false)
  })

  test("treats a root session as watched on the project page with no session open", () => {
    expect(isWatchingSession({ directory: "/repo", sessionId: "sn_3" }, { currentDir: "/repo" })).toBe(true)
  })
})

describe("withinCooldown", () => {
  test("suppresses repeats inside the cooldown window", () => {
    expect(withinCooldown(1000, 5999)).toBe(true)
    expect(withinCooldown(1000, 6000)).toBe(false)
    expect(withinCooldown(0, 10, 5)).toBe(false)
  })
})

describe("attachmentsOmittedDescription", () => {
  test("counts the earlier files left out and skips an empty notice", () => {
    expect(attachmentsOmittedDescription({ omittedCount: 3 })).toEqual({
      key: "attention.attachmentsOmitted.body",
      params: { count: "3" },
    })
    expect(attachmentsOmittedDescription({ omittedCount: 0 })).toBeUndefined()
  })
})

describe("securityNoticeDescription", () => {
  test("counts redactions and skips an empty redaction", () => {
    expect(securityNoticeDescription({ event: "session.dlp.redacted", data: { redactionCount: 2 } })).toEqual({
      key: "attention.redactedCount",
      params: { count: "2" },
    })
    expect(securityNoticeDescription({ event: "session.dlp.redacted", data: { redactionCount: 0 } })).toBeUndefined()
  })

  test("names the first line of a finding and never the matched text", () => {
    expect(
      securityNoticeDescription({
        event: "session.secret.detected",
        data: { reason: "findings", findings: [{ line: 7 }, { line: 3 }] },
      }),
    ).toEqual({ key: "attention.secretLine", params: { line: "3" } })
  })

  test("explains an unreadable policy with its own text", () => {
    expect(
      securityNoticeDescription({
        event: "session.secret.detected",
        data: { reason: "policy_unreadable", findings: [] },
      }),
    ).toEqual({ key: "attention.policyUnreadable", params: {} })
  })
})

describe("budgetNoticeDescription", () => {
  const warned = {
    sessionId: "sn_1",
    scope: "department",
    period: "monthly",
    limit: "cost",
    periodStart: "2026-11-01T00:00:00.000Z",
  } as const

  test("names who the budget belongs to and the period and limit phrase", () => {
    expect(budgetNoticeDescription(warned)).toEqual({
      key: "attention.budget.department",
      budget: "attention.budget.monthlyCost",
    })
    expect(budgetNoticeDescription({ ...warned, scope: "tenant", period: "daily", limit: "tokens" })).toEqual({
      key: "attention.budget.tenant",
      budget: "attention.budget.dailyTokens",
    })
    expect(budgetNoticeDescription({ ...warned, scope: "integration_key", limit: "requests" })).toEqual({
      key: "attention.budget.integrationKey",
      budget: "attention.budget.monthlyRequests",
    })
  })

  test("the English notice reads as one sentence with no dashes", () => {
    const description = budgetNoticeDescription(warned)
    const text = en[description.key].replace("{{budget}}", en[description.budget])
    expect(text).toBe(
      "Your department's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(text).not.toMatch(/[–—]/)
  })
})
