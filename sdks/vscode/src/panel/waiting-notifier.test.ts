import { describe, expect, it } from "bun:test"
import type { EngineFrame } from "./protocol"
import { parseEventData } from "./engine-events"
import { WaitingNotifier } from "./waiting-notifier"
import progress from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.improvement.progress.json"
import lessons from "../../../../packages/sdk/contract/v1/fixtures/HarnessLessonList.one.json"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"
const OTHER = "sn_01jcz8k3m5n6p7q8r9s0t00099"

function frame(event: string, data: unknown): EngineFrame {
  const parsed = parseEventData(JSON.stringify({ event, workspace: null, data }))
  if (!parsed) throw new Error(`fixture ${event} does not parse`)
  return parsed
}

const question = (id: string, sessionId: string, extra: object = {}) =>
  frame("question.requested", {
    question: { id, sessionId, items: [{ text: "Which?", heading: "", choices: [] }], ...extra },
  })

const hold = (sessionId: string, acknowledgementRequired: boolean) =>
  frame("session.policy_blocked", {
    sessionId,
    hold: { class: "file_delete", heldAt: "2026-12-18T01:00:00.000Z", reason: "policy_blocked", acknowledgementRequired },
  })

const lesson = { ...lessons.data[0], status: "pending" }
const withLesson = frame(progress.event, { ...progress.data, sessionId: ROOT, phase: "finished", pendingLesson: lesson })

function notifier(focused: boolean) {
  const shown: string[] = []
  const state = { focused }
  const waits = new WaitingNotifier({ focused: () => state.focused, notify: (text) => shown.push(text) })
  return { waits, shown, state }
}

const QA = "qn_01jcz8k3m5n6p7q8r9s0t00001"
const QB = "qn_01jcz8k3m5n6p7q8r9s0t00002"

describe("WaitingNotifier", () => {
  it("raises one window notification per waiting item while the window is not focused", () => {
    const { waits, shown } = notifier(false)
    waits.onFrame(question(QA, ROOT), ROOT)
    waits.onFrame(question(QA, ROOT), ROOT)
    waits.onFrame(question(QB, CHILD, { rootSessionId: ROOT, agent: "explore" }), ROOT)
    waits.onFrame(withLesson, ROOT)
    waits.onFrame(withLesson, ROOT)
    waits.onFrame(hold(ROOT, true), ROOT)
    expect(shown).toEqual([
      "Ellmgate is waiting for your answer.",
      "Ellmgate's explore sub-agent is waiting for your answer.",
      "Ellmgate's improvement loop suggests a lesson. Keep or discard it in the chat.",
      "Ellmgate paused this chat until you acknowledge your organisation's policy.",
    ])
  })

  it("stays quiet while the window is focused, and for items it was focused for", () => {
    const { waits, shown, state } = notifier(true)
    waits.onFrame(question(QA, ROOT), ROOT)
    state.focused = false
    waits.onFrame(question(QA, ROOT), ROOT)
    expect(shown).toEqual([])
  })

  it("ignores other conversations, a hold without an acknowledgement and progress without a lesson", () => {
    const { waits, shown } = notifier(false)
    waits.onFrame(question(QA, OTHER), ROOT)
    waits.onFrame(question(QB, CHILD, { rootSessionId: OTHER, agent: "explore" }), ROOT)
    waits.onFrame(hold(ROOT, false), ROOT)
    waits.onFrame(hold(OTHER, true), ROOT)
    waits.onFrame(frame(progress.event, { ...progress.data, sessionId: ROOT }), ROOT)
    waits.onFrame(question(QA, ROOT), undefined)
    expect(shown).toEqual([])
  })

  it("names the labelled asker without the markup an untrusted name carries", () => {
    const { waits, shown } = notifier(false)
    waits.onFrame(question(QA, CHILD, {
      rootSessionId: ROOT, agent: "[x](command:y)", harnessCheck: { script: "lint", event: "before_finish" },
    }), ROOT)
    expect(shown).toEqual(["Harness check `lint` after finishing: Ellmgate's xcommandy sub-agent is waiting for your answer."])
  })
})
