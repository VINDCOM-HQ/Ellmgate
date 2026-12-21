import { describe, expect, test } from "bun:test"
import type { HarnessLesson, ImprovementProgressEvent } from "@ellmgate-ai/sdk"
import { MAX_LOOPS, attemptTone, loopView, withProgress, type LoopBook } from "./improvement"

const lesson: HarnessLesson = {
  id: "ls_1",
  workspacePath: "/w",
  persona: "build",
  kind: "add_regression_test",
  subject: "tests",
  note: "Add a regression test for the bug before fixing it.",
  status: "pending",
  evidence: { loopId: "lp_1", sessionId: "sn_root", candidate: 1 },
  provenance: { persona: "build", harnessVersion: 1, providerId: "p", modelId: "m", recordedAt: "2026-12-18T01:00:00.000Z" },
  createdAt: "2026-12-18T01:00:00.000Z",
  expiresAt: "2027-01-17T01:00:00.000Z",
  wins: 0,
  losses: 0,
  retired: false,
}

const progress = (overrides: Partial<ImprovementProgressEvent> = {}): ImprovementProgressEvent => ({
  sessionId: "sn_root",
  loopId: "lp_1",
  phase: "probing",
  probes: [
    { index: 0, sessionId: "sn_p0", status: "finished", costUsd: 0.12 },
    { index: 1, sessionId: "sn_p1", status: "running", costUsd: 0.05 },
  ],
  costUsd: 0.2,
  ceilingUsd: 1,
  ...overrides,
})

describe("loopView", () => {
  test("shows the phase, each attempt by its engine index and the spend against the ceiling", () => {
    const view = loopView(progress())
    expect(view.phase).toBe("probing")
    expect(view.attempts).toEqual([
      { index: 0, sessionId: "sn_p0", status: "finished", cost: "$0.12" },
      { index: 1, sessionId: "sn_p1", status: "running", cost: "$0.05" },
    ])
    expect(view).toMatchObject({ spent: "$0.20", ceiling: "$1.00", percent: 20, finished: false })
  })

  test("caps the meter at the ceiling", () => {
    expect(loopView(progress({ costUsd: 1.4 })).percent).toBe(100)
  })

  test("shows an empty meter when the ceiling is not a positive number", () => {
    expect(loopView(progress({ ceilingUsd: 0 })).percent).toBe(0)
  })

  test("marks a finished loop and carries its pending lesson", () => {
    const view = loopView(progress({ phase: "finished", pendingLesson: lesson }))
    expect(view.finished).toBe(true)
    expect(view.pendingLesson?.id).toBe("ls_1")
  })

  test("sorts attempts by index", () => {
    const view = loopView(
      progress({
        probes: [
          { index: 2, sessionId: "sn_p2", status: "waiting", costUsd: 0 },
          { index: 0, sessionId: "sn_p0", status: "finished", costUsd: 0 },
        ],
      }),
    )
    expect(view.attempts.map((attempt) => attempt.index)).toEqual([0, 2])
  })
})

describe("withProgress", () => {
  test("keeps the latest progress per conversation", () => {
    const book = withProgress(withProgress({}, progress()), progress({ phase: "selecting" }))
    expect(book.sn_root?.phase).toBe("selecting")
  })

  test("forgets the oldest conversation past the limit", () => {
    const book = Array.from({ length: MAX_LOOPS + 1 }, (_, index) => `sn_${index}`).reduce<LoopBook>(
      (current, sessionId) => withProgress(current, progress({ sessionId })),
      {},
    )
    expect(Object.keys(book)).toHaveLength(MAX_LOOPS)
    expect(book.sn_0).toBeUndefined()
  })
})

describe("attemptTone", () => {
  test("reads each attempt status", () => {
    expect(attemptTone("finished")).toBe("success")
    expect(attemptTone("failed")).toBe("danger")
    expect(attemptTone("stopped")).toBe("warning")
    expect(attemptTone("running")).toBe("info")
    expect(attemptTone("waiting")).toBeUndefined()
  })
})
