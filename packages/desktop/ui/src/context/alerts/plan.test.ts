import { describe, expect, test } from "bun:test"
import type { AgentSession, EventFrame, TurnError } from "@ellmgate-ai/sdk"
import { planAlert, pruneAlerts, sessionHref, type AlertRecord, type PlanContext } from "./plan"

const context = (overrides: Partial<PlanContext> = {}): PlanContext => ({
  directory: "/repo",
  now: 1_000,
  isViewed: () => false,
  findSession: () => undefined,
  t: (key) => key,
  ...overrides,
})

const href = (sessionId?: string) => sessionHref("/repo", sessionId)
const at = (frame: EventFrame) => frame

describe("planNotification", () => {
  test("idle root session records a turn and notifies", () => {
    const reaction = planAlert(
      context({ findSession: () => ({ id: "s1", title: "Fix bug" }) as AgentSession }),
      at({ event: "session.turn.finished", workspace: "/repo", data: { sessionId: "s1" } }),
    )
    expect(reaction.record).toMatchObject({ type: "turn-complete", session: "s1", directory: "/repo", viewed: false })
    expect(reaction.sound).toBe("agent")
    expect(reaction.notify).toEqual({
      channel: "agent",
      title: "attention.reply.ready",
      body: "Fix bug",
      href: href("s1"),
    })
  })

  test("idle child session is ignored", () => {
    const reaction = planAlert(
      context({ findSession: () => ({ id: "c", parentId: "p" }) as AgentSession }),
      at({ event: "session.turn.finished", workspace: "/repo", data: { sessionId: "c" } }),
    )
    expect(reaction).toEqual({ toasts: [] })
  })

  test("error without session records against global and links to the project", () => {
    const error: TurnError = { code: "upstream_error", message: "kaput" }
    const reaction = planAlert(context(), at({ event: "session.turn.failed", workspace: "/repo", data: { error } }))
    expect(reaction.record).toMatchObject({ type: "error", session: "global", error })
    expect(reaction.notify?.body).toBe("kaput")
    expect(reaction.notify?.href).toBe(href())
    expect(reaction.toasts).toEqual([])
  })

  test("viewed overflow errors raise a toast and use the overflow text", () => {
    const reaction = planAlert(
      context({ isViewed: () => true }),
      at({
        event: "session.turn.failed",
        workspace: "/repo",
        data: { sessionId: "s1", error: { code: "context_length_exceeded", message: "Too long" } },
      }),
    )
    expect(reaction.toasts).toEqual([{ description: "Too long", tone: "error", glyph: "circle-ban-sign" }])
    expect(reaction.notify?.body).toBe("Too long")
  })

  test("approval requests chime and leave the OS notification to the waiting notices", () => {
    const reaction = planAlert(
      context(),
      at({
        event: "approval.requested",
        workspace: "/repo",
        data: {
          approval: {
            id: "ap_1",
            sessionId: "s1",
            permission: "bash",
            patterns: [],
            metadata: { mcp: false, severity: "normal", sessionApproval: false },
            alwaysPatterns: [],
          },
        },
      }),
    )
    expect(reaction.notify).toBeUndefined()
    expect(reaction.record?.type).toBe("permission-ask")
    expect(reaction.sound).toBe("permissions")
  })

  test("compaction only toasts when the session is open", () => {
    const compacted = at({ event: "session.context.compacted", workspace: "/repo", data: { sessionId: "s" } })
    expect(planAlert(context(), compacted).toasts).toEqual([])
    expect(planAlert(context({ isViewed: () => true }), compacted).toasts).toHaveLength(1)
  })

  test("background failures toast and notify on the errors channel", () => {
    const reaction = planAlert(
      context(),
      at({
        event: "session.background_task.failed",
        workspace: "/repo",
        data: { sessionId: "s1", parentSessionId: "s0", title: "Index", code: "background_task_failed" },
      }),
    )
    expect(reaction.record).toBeUndefined()
    expect(reaction.toasts).toEqual([{ title: "attention.background.failed", description: "Index", tone: "error" }])
    expect(reaction.notify?.channel).toBe("errors")
  })
})

describe("pruneNotifications", () => {
  const entry = (time: number): AlertRecord => ({ type: "turn-complete", time, viewed: false })

  test("drops expired entries", () => {
    const now = 40 * 24 * 60 * 60 * 1000
    expect(pruneAlerts([entry(0), entry(now)], now)).toEqual([entry(now)])
  })

  test("keeps the newest 500", () => {
    const list = Array.from({ length: 510 }, (_, index) => entry(1_000 + index))
    const pruned = pruneAlerts(list, 2_000)
    expect(pruned).toHaveLength(500)
    expect(pruned[0]?.time).toBe(1_010)
  })
})
