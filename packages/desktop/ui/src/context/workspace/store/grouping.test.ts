import { describe, expect, test } from "bun:test"
import type { Workspace } from "@ellmgate-ai/sdk"
import { groupBySession, staleSessionKeys, summariseFailures, visibleProjects } from "./grouping"

describe("groupBySession", () => {
  test("groups by session, sorts by id and skips incomplete rows", () => {
    const grouped = groupBySession([
      { id: "b", sessionId: "s1" },
      { id: "a", sessionId: "s1" },
      { id: "c", sessionId: "s2" },
      { id: "", sessionId: "s2" },
      null,
    ])
    expect(grouped).toEqual({
      s1: [
        { id: "a", sessionId: "s1" },
        { id: "b", sessionId: "s1" },
      ],
      s2: [{ id: "c", sessionId: "s2" }],
    })
  })
})

describe("staleSessionKeys", () => {
  test("lists keys missing from the incoming set", () => {
    expect(staleSessionKeys({ a: [], b: [] }, { b: [] })).toEqual(["a"])
  })
})

describe("visibleProjects", () => {
  test("drops test worktrees and sorts by id", () => {
    const projects = [
      { id: "b", worktreePath: "/repo" },
      { id: "a", worktreePath: "/tmp/ellmgate-test-1" },
      { id: "c", worktreePath: "" },
      { id: "0", worktreePath: "/x" },
    ] as Workspace[]
    expect(visibleProjects(projects).map((p) => p.id)).toEqual(["0", "b"])
  })
})

describe("summariseFailures", () => {
  const FALLBACK = "Unexpected error"

  test("returns nothing without failures", () => {
    expect(summariseFailures([], FALLBACK)).toBeUndefined()
  })

  test("reports the first message and a count of the rest", () => {
    expect(summariseFailures([new Error("boom")], FALLBACK)).toBe("boom")
    expect(summariseFailures([new Error("boom"), "x", "y"], FALLBACK)).toBe("boom (+2 more)")
  })

  test("reads the engine error envelope instead of printing [object Object]", () => {
    const envelope = { error: { code: "sign_in_required", message: "Sign in to continue." } }
    expect(summariseFailures([envelope, envelope], FALLBACK)).toBe("Sign in to continue. (+1 more)")
  })

  test("falls back when the failure carries no readable message", () => {
    expect(summariseFailures([{ status: 500 }], FALLBACK)).toBe(FALLBACK)
  })
})
