import { describe, expect, test } from "bun:test"
import type { HarnessTriggerRanEvent } from "@ellmgate-ai/sdk"
import {
  MAX_RESULTS_PER_TURN,
  MAX_SESSIONS,
  countsForOpenSession,
  outcomeTone,
  recordTrigger,
  triggerResult,
  type TriggerBook,
} from "./trigger-results"

const ROOT = "sn_root"

const ran = (overrides: Partial<HarnessTriggerRanEvent> = {}): HarnessTriggerRanEvent => ({
  resultId: "tr_1",
  sessionId: ROOT,
  event: "before_finish",
  action: "run_script",
  name: "lint",
  outcome: "failed",
  exitCode: 2,
  ...overrides,
})

describe("countsForOpenSession", () => {
  const none: ReadonlySet<string> = new Set()

  test("counts the open session's own results and those of its sub-agents", () => {
    expect(countsForOpenSession(ran(), ROOT, none)).toBe(true)
    expect(countsForOpenSession(ran({ sessionId: "sn_child", rootSessionId: ROOT }), ROOT, none)).toBe(true)
  })

  test("counts a sub-agent's own results when the sub-agent is the open session", () => {
    expect(countsForOpenSession(ran({ sessionId: "sn_child", rootSessionId: ROOT }), "sn_child", none)).toBe(true)
  })

  test("counts results from the open sub-agent's own sub-agents through the tree it holds", () => {
    const event = ran({ sessionId: "sn_grandchild", rootSessionId: ROOT })
    expect(countsForOpenSession(event, "sn_child", new Set(["sn_grandchild"]))).toBe(true)
    expect(countsForOpenSession(event, "sn_child", none)).toBe(false)
  })

  test("leaves out another conversation's results and the parent's when a sub-agent is open", () => {
    expect(countsForOpenSession(ran({ sessionId: "sn_other" }), ROOT, none)).toBe(false)
    expect(countsForOpenSession(ran({ sessionId: "sn_child", rootSessionId: "sn_other" }), ROOT, none)).toBe(false)
    expect(countsForOpenSession(ran(), "sn_child", none)).toBe(false)
  })
})

describe("triggerResult", () => {
  test("keeps the name, event, outcome and exit code only", () => {
    expect(triggerResult(ran({ resultId: "tr_3" }))).toEqual({
      key: "tr_3",
      sessionId: ROOT,
      name: "lint",
      event: "before_finish",
      action: "run_script",
      outcome: "failed",
      exitCode: 2,
      childSessionId: undefined,
    })
  })

  test("cleans a hostile name and keeps the reviewer's session", () => {
    const result = triggerResult(
      ran({ action: "delegate_check", name: "rev‮iew", outcome: "delegated", exitCode: undefined, childSessionId: "sn_r" }),
    )
    expect(result.name).toBe("review")
    expect(result.childSessionId).toBe("sn_r")
  })

  test("drops an exit code the engine sent for an outcome other than failed", () => {
    expect(triggerResult(ran({ outcome: "passed", exitCode: 0 })).exitCode).toBeUndefined()
  })
})

describe("recordTrigger", () => {
  test("files results under the turn that was running", () => {
    const first = recordTrigger({}, ROOT, "mg_1", triggerResult(ran()))
    const second = recordTrigger(first, ROOT, "mg_1", triggerResult(ran({ resultId: "tr_2", outcome: "passed" })))
    expect(second[ROOT]?.mg_1?.map((result) => result.outcome)).toEqual(["failed", "passed"])
    expect(first[ROOT]?.mg_1).toHaveLength(1)
  })

  test("records a result the session already holds once, under the turn it first arrived in", () => {
    const first = recordTrigger({}, ROOT, "mg_1", triggerResult(ran()))
    const again = recordTrigger(first, ROOT, "mg_2", triggerResult(ran()))
    expect(again[ROOT]?.mg_1).toHaveLength(1)
    expect(again[ROOT]?.mg_2).toBeUndefined()
  })

  test("keeps the newest results when a turn runs many checks", () => {
    const book = Array.from({ length: MAX_RESULTS_PER_TURN + 5 }, (_, index) => index).reduce<TriggerBook>(
      (current, index) => recordTrigger(current, ROOT, "mg_1", triggerResult(ran({ resultId: `tr_${index}` }))),
      {},
    )
    expect(book[ROOT]?.mg_1).toHaveLength(MAX_RESULTS_PER_TURN)
    expect(book[ROOT]?.mg_1?.at(-1)?.key).toBe(`tr_${MAX_RESULTS_PER_TURN + 4}`)
  })

  test("forgets the conversation seen longest ago past the limit", () => {
    const book = Array.from({ length: MAX_SESSIONS + 1 }, (_, index) => `sn_${index}`).reduce<TriggerBook>(
      (current, id) => recordTrigger(current, id, "mg_1", triggerResult(ran({ sessionId: id }))),
      {},
    )
    expect(Object.keys(book)).toHaveLength(MAX_SESSIONS)
    expect(book.sn_0).toBeUndefined()
  })
})

describe("outcomeTone", () => {
  test("reads passed as good, failures and refusals as bad and stops as warnings", () => {
    expect(outcomeTone("passed")).toBe("success")
    expect(outcomeTone("failed")).toBe("danger")
    expect(outcomeTone("digest_mismatch")).toBe("danger")
    expect(outcomeTone("limit")).toBe("warning")
    expect(outcomeTone("delegated")).toBe("info")
    expect(outcomeTone("not_run")).toBe("warning")
  })
})
