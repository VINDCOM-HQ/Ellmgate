import { describe, expect, it } from "bun:test"
import { askedBy, askedInSession, askingSubject } from "./sub-agent-request"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"
const own = { sessionId: ROOT }
const fromExplore = { sessionId: CHILD, rootSessionId: ROOT, agent: "explore" }

describe("askedInSession", () => {
  it("covers the open session's own requests and its sub-agents' requests", () => {
    expect(askedInSession(own, ROOT)).toBe(true)
    expect(askedInSession(fromExplore, ROOT)).toBe(true)
  })

  it("leaves out another conversation and a missing session", () => {
    expect(askedInSession({ sessionId: "sn_other", rootSessionId: "sn_else", agent: "explore" }, ROOT)).toBe(false)
    expect(askedInSession(fromExplore, undefined)).toBe(false)
  })
})

describe("askedBy", () => {
  it("names the sub-agent that asked from its own session", () => {
    expect(askedBy(fromExplore, ROOT)).toBe("Asked by the explore sub-agent")
  })

  it("names nobody for the open session's own request or an unnamed one", () => {
    expect(askedBy(own, ROOT)).toBeUndefined()
    expect(askedBy(fromExplore, CHILD)).toBeUndefined()
    expect(askedBy({ sessionId: CHILD, rootSessionId: ROOT }, ROOT)).toBeUndefined()
  })
})

describe("askingSubject", () => {
  it("says which sub-agent wants the approval", () => {
    expect(askingSubject(fromExplore)).toBe("Ellmgate's explore sub-agent")
    expect(askingSubject(own)).toBe("Ellmgate")
  })
})
