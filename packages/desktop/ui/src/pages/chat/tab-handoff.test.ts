import { describe, expect, test } from "bun:test"
import { planTabHandoff, TAB_HANDOFF_WINDOW_MS } from "./tab-handoff"

const base = {
  pending: { dir: "d", id: "s", at: 1_000 },
  now: 2_000,
  sessionId: "s",
  directory: "d",
  workspace: { all: ["file://a", "file://b"], active: "file://b" },
  session: { all: [] },
}

describe("planTabHandoff", () => {
  test("moves workspace tabs into an empty session", () => {
    expect(planTabHandoff(base)).toEqual({ action: "move", tabs: ["file://a", "file://b"], active: "file://b" })
  })

  test("falls back to the first tab when the active one is missing", () => {
    const plan = planTabHandoff({ ...base, workspace: { all: ["file://a"], active: "file://z" } })
    expect(plan).toEqual({ action: "move", tabs: ["file://a"], active: "file://a" })
  })

  test("keeps a handoff meant for another session", () => {
    expect(planTabHandoff({ ...base, sessionId: "other" })).toEqual({ action: "keep" })
    expect(planTabHandoff({ ...base, pending: undefined })).toEqual({ action: "keep" })
  })

  test("discards stale or unusable handoffs", () => {
    expect(planTabHandoff({ ...base, now: 1_000 + TAB_HANDOFF_WINDOW_MS + 1 })).toEqual({ action: "discard" })
    expect(planTabHandoff({ ...base, directory: "x" })).toEqual({ action: "discard" })
    expect(planTabHandoff({ ...base, workspace: { all: [] } })).toEqual({ action: "discard" })
    expect(planTabHandoff({ ...base, session: { all: ["file://c"] } })).toEqual({ action: "discard" })
  })
})
