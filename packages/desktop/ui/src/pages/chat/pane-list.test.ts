import { describe, expect, test } from "bun:test"
import {
  paneCandidates,
  paneRequestFrom,
  SESSION_PANE_EVENT,
  swapIntoPrimary,
  withPane,
  withoutPane,
} from "./pane-list"

describe("pane list", () => {
  test("adds a pane once and never the primary session", () => {
    const panes = ["a"]
    expect(withPane(panes, "a", "p")).toBe(panes)
    expect(withPane(panes, "p", "p")).toBe(panes)
    expect(withPane(panes, "b", "p")).toEqual(["a", "b"])
  })

  test("removes a pane", () => {
    expect(withoutPane(["a", "b"], "a")).toEqual(["b"])
  })

  test("promotes a pane and parks the old primary first", () => {
    expect(swapIntoPrimary(["a", "b"], "b", "p")).toEqual(["p", "a"])
    expect(swapIntoPrimary(["a", "b"], "b", undefined)).toEqual(["a"])
  })
})

describe("paneRequestFrom", () => {
  test("reads the session id from the custom event", () => {
    expect(paneRequestFrom(new CustomEvent(SESSION_PANE_EVENT, { detail: { sessionId: "s1" } }))).toBe("s1")
  })

  test("rejects malformed events", () => {
    expect(paneRequestFrom(new Event(SESSION_PANE_EVENT))).toBeUndefined()
    expect(paneRequestFrom(new CustomEvent(SESSION_PANE_EVENT, { detail: { sessionId: 4 } }))).toBeUndefined()
    expect(paneRequestFrom(new CustomEvent(SESSION_PANE_EVENT, { detail: { sessionId: "" } }))).toBeUndefined()
  })
})

describe("paneCandidates", () => {
  test("lists root sessions other than the current one", () => {
    const sessions = [{ id: "a" }, { id: "b", parentId: "a" }, { id: "c" }]
    expect(paneCandidates(sessions, "a").map((item) => item.id)).toEqual(["c"])
  })

  test("caps the list", () => {
    const many = Array.from({ length: 80 }, (_, index) => ({ id: String(index) }))
    expect(paneCandidates(many, undefined)).toHaveLength(50)
  })
})
