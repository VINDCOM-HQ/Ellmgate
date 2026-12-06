import { describe, it, expect } from "bun:test"
import type { McpSeverity, McpState } from "./inventory"
import { gateLabel, severityPresentation, statePresentation } from "./presentation"

const ALL_STATES: McpState[] = ["ready", "needsAuth", "unavailable", "stale", "unreachable"]

describe("statePresentation", () => {
  it("gives every one of the five states its own label and its own icon", () => {
    const labels = ALL_STATES.map((state) => statePresentation(state).label)
    const icons = ALL_STATES.map((state) => statePresentation(state).icon)
    expect(new Set(labels).size).toBe(ALL_STATES.length)
    expect(new Set(icons).size).toBe(ALL_STATES.length)
  })

  it("uses the same words the TUI uses, so the two surfaces never disagree", () => {
    expect(ALL_STATES.map((state) => statePresentation(state).label)).toEqual([
      "ready",
      "needs authorisation",
      "unavailable",
      "policy stale",
      "status unknown",
    ])
  })

  it("never lets a server needing authorisation read as one that is down", () => {
    const needsAuth = statePresentation("needsAuth")
    const unavailable = statePresentation("unavailable")
    expect(needsAuth.label).not.toBe(unavailable.label)
    expect(needsAuth.icon).not.toBe(unavailable.icon)
    expect(needsAuth.tone).not.toBe(unavailable.tone)
    expect(needsAuth.explanation).not.toBe(unavailable.explanation)
    expect(needsAuth.tone).toBe("warn")
    expect(unavailable.tone).toBe("error")
  })

  it("explains what a developer can do about each state", () => {
    const explanations = ALL_STATES.map((state) => statePresentation(state).explanation)
    expect(new Set(explanations).size).toBe(ALL_STATES.length)
    for (const explanation of explanations) expect(explanation.length).toBeGreaterThan(0)
  })

  it("says a stale policy refuses MCP calls while local tools keep working", () => {
    expect(statePresentation("stale").explanation.toLowerCase()).toContain("local tools are unaffected")
    expect(statePresentation("stale").explanation.toLowerCase()).toContain("refused")
    expect(statePresentation("unreachable").explanation.toLowerCase()).toContain("local tools are unaffected")
  })

  it("tones a ready server as ok and a broken one as an error", () => {
    expect(statePresentation("ready").tone).toBe("ok")
    expect(statePresentation("unavailable").tone).toBe("error")
    expect(statePresentation("stale").tone).toBe("error")
    expect(statePresentation("unreachable").tone).toBe("error")
  })

  it("gives every state a theme colour", () => {
    expect(statePresentation("ready").color).toBeDefined()
    expect(statePresentation("needsAuth").color).toBeDefined()
    expect(statePresentation("unavailable").color).toBeDefined()
  })
})

describe("severityPresentation", () => {
  it("names each severity and keeps read visually quieter than destructive", () => {
    const severities: McpSeverity[] = ["read", "unknown", "destructive", "forced"]
    expect(severities.map((severity) => severityPresentation(severity).label)).toEqual([
      "read",
      "unknown",
      "destructive",
      "forced",
    ])
    expect(severityPresentation("read").tone).toBe("muted")
    expect(severityPresentation("destructive").tone).toBe("error")
    expect(severityPresentation("unknown").tone).toBe("warn")
    expect(severityPresentation("forced").tone).toBe("warn")
    expect(severityPresentation("read").tone).not.toBe(severityPresentation("destructive").tone)
  })
})

describe("gateLabel", () => {
  it("names a human gate and says nothing when none is required", () => {
    expect(gateLabel("human")).toBe("human gate")
    expect(gateLabel("notRequired")).toBe("")
  })
})
