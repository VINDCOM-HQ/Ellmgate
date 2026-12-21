import { describe, expect, test } from "bun:test"
import type { EventFrame } from "@ellmgate-ai/sdk"
import { createNotifiedOnce, waitingCopy, waitingItemOf } from "./waiting-notices"

const frame = (event: string, data: unknown) => ({ event, workspace: "/w", data }) as EventFrame

describe("waitingItemOf", () => {
  test("an approval waits on the person, in the conversation they see", () => {
    const asked = frame("approval.requested", {
      approval: { id: "ap_1", sessionId: "sn_child", rootSessionId: "sn_root", permission: "bash" },
    })
    expect(waitingItemOf(asked)).toEqual({ key: "approval:ap_1", sessionId: "sn_root", kind: "permission" })
  })

  test("a question waits on the person", () => {
    const asked = frame("question.requested", { question: { id: "qn_1", sessionId: "sn_root", items: [] } })
    expect(waitingItemOf(asked)).toEqual({ key: "question:qn_1", sessionId: "sn_root", kind: "question" })
  })

  test("a pending lesson waits on the person", () => {
    const progress = frame("improvement.progress", { sessionId: "sn_root", pendingLesson: { id: "ls_1" } })
    expect(waitingItemOf(progress)).toEqual({ key: "lesson:ls_1", sessionId: "sn_root", kind: "lesson" })
  })

  test("loop progress without a lesson waits on nobody", () => {
    expect(waitingItemOf(frame("improvement.progress", { sessionId: "sn_root" }))).toBeUndefined()
  })

  test("a policy hold that needs acknowledging waits on the person", () => {
    const held = frame("session.policy_blocked", {
      sessionId: "sn_root",
      hold: { heldAt: "2026-12-18T01:00:00.000Z", acknowledgementRequired: true },
    })
    expect(waitingItemOf(held)).toEqual({
      key: "hold:sn_root:2026-12-18T01:00:00.000Z",
      sessionId: "sn_root",
      kind: "hold",
    })
  })

  test("a policy block that needs no acknowledgement waits on nobody", () => {
    const blocked = frame("session.policy_blocked", {
      sessionId: "sn_root",
      hold: { heldAt: "2026-12-18T01:00:00.000Z", acknowledgementRequired: false },
    })
    expect(waitingItemOf(blocked)).toBeUndefined()
  })

  test("other events wait on nobody", () => {
    expect(waitingItemOf(frame("session.turn.finished", { sessionId: "sn_root" }))).toBeUndefined()
  })
})

describe("createNotifiedOnce", () => {
  test("lets each waiting item through once", () => {
    const once = createNotifiedOnce()
    expect(once.first("approval:ap_1")).toBe(true)
    expect(once.first("approval:ap_1")).toBe(false)
    expect(once.first("approval:ap_2")).toBe(true)
  })

  test("forgets the oldest items past its limit", () => {
    const once = createNotifiedOnce(2)
    once.first("a")
    once.first("b")
    once.first("c")
    expect(once.first("a")).toBe(true)
    expect(once.first("c")).toBe(false)
  })
})

describe("waitingCopy", () => {
  test("uses the approval and question words the app already shows", () => {
    expect(waitingCopy("permission").title).toBe("attention.approval.title")
    expect(waitingCopy("question").title).toBe("attention.ask.title")
  })

  test("names a lesson and a hold", () => {
    expect(waitingCopy("lesson")).toEqual({ title: "attention.lesson.title", description: "attention.lesson.body" })
    expect(waitingCopy("hold")).toEqual({ title: "attention.hold.title", description: "attention.hold.body" })
  })
})
