import { describe, expect, test } from "bun:test"
import type { EventFrame, SubAgentRun } from "@ellmgate-ai/sdk"
import { scopeSummary, statusTone, touchesTree, treeRows, treeSummary } from "./sub-agent-tree"

const ROOT = "sn_root"

const run = (sessionId: string, parentId: string, status: SubAgentRun["status"] = "running"): SubAgentRun => ({
  sessionId,
  parentId,
  title: `Run ${sessionId}`,
  status,
  createdAt: "2026-12-18T01:00:00.000Z",
})

describe("treeRows", () => {
  test("indents each sub-agent under the session that started it", () => {
    const runs = [run("sn_a", ROOT), run("sn_b", "sn_a"), run("sn_c", ROOT)]
    expect(treeRows(runs, ROOT).map((row) => [row.run.sessionId, row.depth])).toEqual([
      ["sn_a", 0],
      ["sn_b", 1],
      ["sn_c", 0],
    ])
  })

  test("puts a sub-agent whose parent was trimmed at the top level", () => {
    expect(treeRows([run("sn_x", "sn_gone")], ROOT).map((row) => row.depth)).toEqual([0])
  })

  test("caps the indent so a deep chain stays readable", () => {
    const chain = ["sn_1", "sn_2", "sn_3", "sn_4", "sn_5", "sn_6"].map((id, index, ids) =>
      run(id, index === 0 ? ROOT : ids[index - 1]!),
    )
    expect(treeRows(chain, ROOT).at(-1)?.depth).toBe(4)
  })
})

describe("treeSummary", () => {
  test("counts active, waiting and failed sub-agents", () => {
    const runs = [
      run("sn_a", ROOT, "running"),
      run("sn_b", ROOT, "waiting"),
      run("sn_c", ROOT, "queued"),
      run("sn_d", ROOT, "failed"),
      run("sn_e", ROOT, "finished"),
      run("sn_f", ROOT, "stopped"),
    ]
    expect(treeSummary(runs)).toEqual({ total: 6, active: 3, waiting: 1, failed: 1 })
  })
})

describe("statusTone", () => {
  test("gives every status a tone that reads the same as elsewhere", () => {
    expect(statusTone("finished")).toBe("success")
    expect(statusTone("failed")).toBe("danger")
    expect(statusTone("waiting")).toBe("warning")
    expect(statusTone("running")).toBe("info")
    expect(statusTone("queued")).toBeUndefined()
    expect(statusTone("stopped")).toBeUndefined()
  })
})

describe("scopeSummary", () => {
  test("shows the first path and how many more", () => {
    expect(scopeSummary(["src/**", "docs/**", "tests/**"])).toEqual({ first: "src/**", more: 2 })
  })

  test("shows nothing without a scope", () => {
    expect(scopeSummary(undefined)).toBeUndefined()
    expect(scopeSummary([])).toBeUndefined()
  })

  test("cleans a hostile path", () => {
    expect(scopeSummary(["src/‮**"])).toEqual({ first: "src/**", more: 0 })
  })
})

describe("touchesTree", () => {
  const ids = new Set(["sn_a"])
  const frame = (event: string, data: unknown) => ({ event, workspace: "/w", data }) as EventFrame

  test("refetches for the open session and every sub-agent in its tree", () => {
    expect(touchesTree(frame("session.turn.finished", { sessionId: ROOT }), ROOT, ids)).toBe(true)
    expect(touchesTree(frame("session.turn.finished", { sessionId: "sn_a" }), ROOT, ids)).toBe(true)
    expect(touchesTree(frame("session.activity.changed", { activity: { sessionId: "sn_a" } }), ROOT, ids)).toBe(true)
  })

  test("refetches when a new sub-agent opens under the tree", () => {
    const opened = frame("session.opened", { session: { id: "sn_new", parentId: "sn_a" } })
    expect(touchesTree(opened, ROOT, ids)).toBe(true)
  })

  test("refetches for requests and trigger results labelled with the root", () => {
    const asked = frame("question.requested", { question: { id: "qn_1", sessionId: "sn_z", rootSessionId: ROOT } })
    const ran = frame("harness.trigger.ran", { sessionId: "sn_z", rootSessionId: ROOT })
    expect(touchesTree(asked, ROOT, ids)).toBe(true)
    expect(touchesTree(ran, ROOT, ids)).toBe(true)
  })

  test("refetches on approval and question outcomes in the tree", () => {
    expect(touchesTree(frame("approval.resolved", { sessionId: "sn_a", approvalId: "ap" }), ROOT, ids)).toBe(true)
    expect(touchesTree(frame("question.dismissed", { sessionId: "sn_a", questionId: "q" }), ROOT, ids)).toBe(true)
    expect(touchesTree(frame("improvement.progress", { sessionId: ROOT }), ROOT, ids)).toBe(true)
  })

  test("ignores other conversations and unrelated events", () => {
    expect(touchesTree(frame("session.turn.finished", { sessionId: "sn_other" }), ROOT, ids)).toBe(false)
    expect(touchesTree(frame("message.changed", { sessionId: ROOT }), ROOT, ids)).toBe(false)
  })
})
