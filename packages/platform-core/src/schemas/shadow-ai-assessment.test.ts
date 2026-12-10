import { describe, expect, it } from "bun:test"
import { ShadowAiAssessment } from "./shadow-ai-assessment"

describe("ShadowAiAssessment", () => {
  it("lets catalogued and custom entries take a verdict", () => {
    expect(ShadowAiAssessment.ClassifiableId.safeParse("agent.anthropic.claude-code").success).toBe(true)
    expect(ShadowAiAssessment.ClassifiableId.safeParse("custom.mcp.acme.internal-tools").success).toBe(true)
  })

  it("refuses a verdict on the generic unclassified detections", () => {
    expect(ShadowAiAssessment.classifiable("mcp.unclassified.server")).toBe(false)
    expect(ShadowAiAssessment.classifiable("custom.mcp.unclassified.server")).toBe(false)
    expect(ShadowAiAssessment.ClassifiableId.safeParse("plugin.unclassified.plugin").success).toBe(false)
  })

  it("refuses ids outside the catalogue id shape", () => {
    expect(ShadowAiAssessment.ClassifiableId.safeParse("../etc").success).toBe(false)
    expect(ShadowAiAssessment.ClassifiableId.safeParse("agent.anthropic.claude-code/extra").success).toBe(false)
  })

  it("accepts a decision with an optional trimmed reason", () => {
    expect(
      ShadowAiAssessment.VerdictBody.parse({ decision: "approved", reason: "  Licensed for engineering  " }),
    ).toEqual({ decision: "approved", reason: "Licensed for engineering" })
    expect(ShadowAiAssessment.VerdictBody.parse({ decision: "unapproved" })).toEqual({ decision: "unapproved" })
  })

  it("refuses unclassified as a decision, unknown keys, blank and oversized reasons", () => {
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "unclassified" }).success).toBe(false)
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", extra: true }).success).toBe(false)
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", reason: "   " }).success).toBe(false)
    expect(
      ShadowAiAssessment.VerdictBody.safeParse({
        decision: "approved",
        reason: "x".repeat(ShadowAiAssessment.MAX_REASON_LENGTH + 1),
      }).success,
    ).toBe(false)
  })

  it("refuses control and bidirectional characters in a reason", () => {
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", reason: "ok\u0000" }).success).toBe(false)
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", reason: "ok\u202e" }).success).toBe(false)
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", reason: "a\u2028b" }).success).toBe(false)
    expect(ShadowAiAssessment.VerdictBody.safeParse({ decision: "approved", reason: "a\u061cb" }).success).toBe(false)
  })

  it("requires at least one remediation route in an assessment", () => {
    const base = {
      lifecycle: { status: "open" },
      verdict: "unclassified",
      enforcement: "not_enforceable",
      gaps: [],
      owner: "organisation",
      needsAction: true,
    }
    expect(ShadowAiAssessment.Assessment.safeParse({ ...base, routes: ["mdm"] }).success).toBe(true)
    expect(ShadowAiAssessment.Assessment.safeParse({ ...base, routes: [] }).success).toBe(false)
  })

  it("requires a reason and an expiry for an accepted risk and a reason for a false positive", () => {
    const componentId = "cli.ollama.ollama"
    expect(ShadowAiAssessment.StateBody.safeParse({ componentId, status: "acknowledged" }).success).toBe(true)
    expect(
      ShadowAiAssessment.StateBody.safeParse({
        componentId,
        status: "risk_accepted",
        reason: "Pilot",
        expiresAt: "2027-01-01T00:00:00.000Z",
      }).success,
    ).toBe(true)
    expect(
      ShadowAiAssessment.StateBody.safeParse({ componentId, status: "risk_accepted", reason: "Pilot" }).success,
    ).toBe(false)
    expect(ShadowAiAssessment.StateBody.safeParse({ componentId, status: "false_positive" }).success).toBe(false)
    expect(ShadowAiAssessment.StateBody.safeParse({ componentId, status: "remediated" }).success).toBe(false)
    expect(
      ShadowAiAssessment.StateBody.safeParse({
        componentId,
        status: "in_progress",
        expiresAt: "2027-01-01T00:00:00.000Z",
      }).success,
    ).toBe(false)
  })
})
