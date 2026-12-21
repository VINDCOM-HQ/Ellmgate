import { describe, expect, test } from "bun:test"
import { askingAgent, blocksComposer, pendingForSession } from "./sub-agent-requests"

const ROOT = "sn_root"
const CHILD = "sn_child"
const OTHER = "sn_other"

const own = { id: "qn_2", sessionId: ROOT }
const fromExplore = { id: "qn_1", sessionId: CHILD, rootSessionId: ROOT, agent: "explore" }
const fromReviewer = { id: "qn_0", sessionId: "sn_grandchild", rootSessionId: ROOT, agent: "reviewer" }
const elsewhere = { id: "qn_3", sessionId: OTHER }
const otherChild = { id: "qn_4", sessionId: "sn_other_child", rootSessionId: OTHER, agent: "explore" }

describe("pendingForSession", () => {
  test("shows the open session's own request first", () => {
    const store = { [ROOT]: [own], [CHILD]: [fromExplore] }
    expect(pendingForSession(store, ROOT)).toBe(own)
  })

  test("shows a sub-agent's request when the open session is its root", () => {
    const store = { [CHILD]: [fromExplore], [OTHER]: [elsewhere] }
    expect(pendingForSession(store, ROOT)).toBe(fromExplore)
  })

  test("takes the oldest sub-agent request first across sub-agents", () => {
    const store = { [CHILD]: [fromExplore], sn_grandchild: [fromReviewer] }
    expect(pendingForSession(store, ROOT)).toBe(fromReviewer)
  })

  test("never shows another conversation's requests", () => {
    const store = { [OTHER]: [elsewhere], sn_other_child: [otherChild] }
    expect(pendingForSession(store, ROOT)).toBeUndefined()
  })

  test("shows nothing without an open session", () => {
    expect(pendingForSession({ [CHILD]: [fromExplore] }, undefined)).toBeUndefined()
  })

  test("still shows a sub-agent's own request when its session is the one open", () => {
    expect(pendingForSession({ [CHILD]: [fromExplore] }, CHILD)).toBe(fromExplore)
  })
})

describe("askingAgent", () => {
  test("names the sub-agent that asked from another session", () => {
    expect(askingAgent(fromExplore, ROOT)).toBe("explore")
  })

  test("names nobody when the open session asked", () => {
    expect(askingAgent(own, ROOT)).toBeUndefined()
    expect(askingAgent(fromExplore, CHILD)).toBeUndefined()
  })

  test("names nobody when the engine gave no agent", () => {
    expect(askingAgent({ id: "qn_5", sessionId: CHILD, rootSessionId: ROOT }, ROOT)).toBeUndefined()
  })
})

describe("blocksComposer", () => {
  test("the open session's own request blocks the message box", () => {
    expect(blocksComposer(own, ROOT)).toBe(true)
  })

  test("a sub-agent's request leaves the message box usable", () => {
    expect(blocksComposer(fromExplore, ROOT)).toBe(false)
    expect(blocksComposer(fromReviewer, ROOT)).toBe(false)
  })

  test("a sub-agent's request blocks when its own session is the one open", () => {
    expect(blocksComposer(fromExplore, CHILD)).toBe(true)
  })

  test("nothing pending blocks nothing", () => {
    expect(blocksComposer(undefined, ROOT)).toBe(false)
  })
})
