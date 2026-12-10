import { describe, expect, it } from "bun:test"
import {
  ORGANISATION_REFUSAL_TEXT,
  POLICY_REFUSAL_TEXT,
  REFUSAL_TEXT_LIMIT,
  TURN_REFUSAL_FALLBACK_TEXT,
  plainRefusalText,
  renderTurnRefusal,
  toolRefusalOf,
} from "./refusal-text.js"

const ESC = "\u001b"
const HOSTILE_MARKUP = '<img src=x onerror="alert(1)">'
const HOSTILE =
  HOSTILE_MARKUP +
  ` ${ESC}[31mred${ESC}[0m ${ESC}]0;owned${ESC}\\ ${ESC}]8;;https://evil.test\u0007link${ESC}]8;;\u0007` +
  ` ‮RTL‬ tab\there\r\nnext \u0000\u0007\u009b2Jend`

describe("plainRefusalText", () => {
  it("keeps ordinary text as it is", () => {
    expect(plainRefusalText("This organisation's web access policy does not permit example.test.")).toBe(
      "This organisation's web access policy does not permit example.test.",
    )
  })

  it("returns nothing for empty, blank or missing text", () => {
    expect(plainRefusalText(undefined)).toBeUndefined()
    expect(plainRefusalText(null)).toBeUndefined()
    expect(plainRefusalText("")).toBeUndefined()
    expect(plainRefusalText(` \n\t${ESC}[0m `)).toBeUndefined()
  })

  it("drops terminal escapes, control characters and direction overrides, and keeps markup as literal text", () => {
    const text = plainRefusalText(HOSTILE)
    expect(text).toBe('<img src=x onerror="alert(1)"> red link RTL tab here next end')
    for (const banned of [ESC, "\u0007", "\u0000", "\u009b", "‮", "‬", "\r", "\n", "\t"]) {
      expect(text?.includes(banned)).toBe(false)
    }
  })

  it("caps very long text on a character boundary with an ellipsis", () => {
    const long = `${"🔒".repeat(REFUSAL_TEXT_LIMIT)}tail`
    const text = plainRefusalText(long) ?? ""
    expect(Array.from(text)).toHaveLength(REFUSAL_TEXT_LIMIT + 1)
    expect(text.endsWith("…")).toBe(true)
    expect(text.includes("tail")).toBe(false)
    expect(text.includes("\ud83d…")).toBe(false)
  })

  it("stays bounded for a huge hostile reason", () => {
    const huge = `${ESC}[31m`.repeat(50_000) + "x".repeat(1_000_000)
    const text = plainRefusalText(huge) ?? ""
    expect(Array.from(text).length).toBeLessThanOrEqual(REFUSAL_TEXT_LIMIT + 1)
    expect(text.includes(ESC)).toBe(false)
  })

  it("replaces a lone surrogate instead of passing it through", () => {
    expect(plainRefusalText("bad \ud83d pair")).toBe("bad pair")
  })

  it("honours a smaller limit", () => {
    expect(plainRefusalText("abcdefgh", 4)).toBe("abcd…")
  })
})

describe("toolRefusalOf", () => {
  it("is nothing for an ordinary tool error, whatever its text", () => {
    expect(toolRefusalOf({ failure: "error", errorMessage: "Organisation Policy Denial" })).toBeUndefined()
    expect(toolRefusalOf({ errorMessage: "permission denied (os error 13)" })).toBeUndefined()
  })

  it("marks an organisation refusal with the plain wording and keeps the matched rule only as detail", () => {
    expect(
      toolRefusalOf({
        failure: "policy_denied",
        refusalSource: "organisation",
        errorMessage: ORGANISATION_REFUSAL_TEXT,
        policyDetail: "This organisation's web access policy does not permit example.test.",
      }),
    ).toEqual({
      kind: "organisation",
      detail: "This organisation's web access policy does not permit example.test.",
    })
    expect(
      toolRefusalOf({
        failure: "permission_denied",
        refusalSource: "organisation",
        errorMessage: ORGANISATION_REFUSAL_TEXT,
        policyDetail: `Your organisation's policy does not allow running commands "rm *".`,
      }),
    ).toEqual({ kind: "organisation", detail: `Your organisation's policy does not allow running commands "rm *".` })
  })

  it("gives an organisation refusal without detail no reason and no detail", () => {
    const refusal = toolRefusalOf({
      failure: "policy_denied",
      refusalSource: "organisation",
      errorMessage: ORGANISATION_REFUSAL_TEXT,
    })
    expect(refusal).toEqual({ kind: "organisation" })
    expect(
      toolRefusalOf({ failure: "permission_denied", refusalSource: "organisation", policyDetail: " \n " }),
    ).toEqual({ kind: "organisation" })
  })

  it("treats a stored refusal with no source as an organisation refusal and never shows its message", () => {
    const legacy = toolRefusalOf({
      failure: "permission_denied",
      errorMessage: `Organisation policy rule bash "rm *" denied this call.`,
    })
    expect(legacy).toEqual({ kind: "organisation" })
    expect(legacy?.reason).toBeUndefined()
    expect(legacy?.detail).toBeUndefined()
    expect(toolRefusalOf({ failure: "policy_denied", errorMessage: "Web access rule evil.test (gambling)" })).toEqual({
      kind: "organisation",
    })
  })

  it("keeps the reason for an agent or built in rule, which is not organisation policy", () => {
    expect(
      toolRefusalOf({
        failure: "permission_denied",
        refusalSource: "agent",
        errorMessage: "Blocked by this agent's permissions: edit is not allowed.",
      }),
    ).toEqual({ kind: "policy", reason: "Blocked by this agent's permissions: edit is not allowed." })
    expect(
      toolRefusalOf({
        failure: "permission_denied",
        refusalSource: "built_in",
        errorMessage: "Blocked by a built-in rule: this path is protected.",
        policyDetail: "ignored",
      }),
    ).toEqual({ kind: "policy", reason: "Blocked by a built-in rule: this path is protected." })
    expect(toolRefusalOf({ failure: "permission_denied", refusalSource: "agent", errorMessage: "  " })).toEqual({
      kind: "policy",
    })
  })

  it("gives a rejection the person's own reason, never the text written for the model", () => {
    expect(
      toolRefusalOf({
        failure: "permission_rejected",
        errorMessage: "The user rejected permission to use this specific tool call with the following feedback: use B",
        feedback: "use B",
      }),
    ).toEqual({ kind: "rejected", reason: "use B" })
    expect(
      toolRefusalOf({
        failure: "permission_rejected",
        errorMessage: "The user rejected permission to use this specific tool call.",
      }),
    ).toEqual({ kind: "rejected" })
  })

  it("marks a dismissed question as dismissed with no reason", () => {
    expect(toolRefusalOf({ failure: "question_dismissed", errorMessage: "The user dismissed this question" })).toEqual({
      kind: "dismissed",
    })
  })

  it("cleans a hostile reason", () => {
    const refusal = toolRefusalOf({ failure: "permission_denied", refusalSource: "agent", errorMessage: HOSTILE })
    expect(refusal?.reason).toBe('<img src=x onerror="alert(1)"> red link RTL tab here next end')
  })

  it("cleans and caps a hostile policy detail", () => {
    const refusal = toolRefusalOf({ failure: "policy_denied", refusalSource: "organisation", policyDetail: HOSTILE })
    expect(refusal?.detail).toBe('<img src=x onerror="alert(1)"> red link RTL tab here next end')
    const long = toolRefusalOf({
      failure: "policy_denied",
      refusalSource: "organisation",
      policyDetail: `${ESC}[31m${"x".repeat(REFUSAL_TEXT_LIMIT * 3)}`,
    })
    expect(Array.from(long?.detail ?? "")).toHaveLength(REFUSAL_TEXT_LIMIT + 1)
    expect(long?.detail?.endsWith("…")).toBe(true)
    expect(long?.detail?.includes(ESC)).toBe(false)
  })

  it("uses the house wording for an organisation refusal", () => {
    expect(ORGANISATION_REFUSAL_TEXT).toBe("Blocked by your organisation's policy.")
  })
})

describe("renderTurnRefusal", () => {
  it("shows the engine's message when it sent one", () => {
    expect(renderTurnRefusal({ code: "tool_denied", message: "A tool this turn needed is not allowed." })).toBe(
      "A tool this turn needed is not allowed.",
    )
  })

  it("falls back to fixed wording for each gateway policy refusal", () => {
    for (const [code, text] of Object.entries(POLICY_REFUSAL_TEXT)) {
      expect(renderTurnRefusal({ code, message: " " })).toBe(text)
    }
  })

  it("names the policy and what to do next in plain Australian English with no dashes", () => {
    for (const text of Object.values(POLICY_REFUSAL_TEXT)) {
      expect(text).toMatch(/organisation/)
      expect(text).not.toMatch(/[–—]|organization/)
      expect(text.endsWith(".")).toBe(true)
    }
  })

  it("explains an MCP tool timeout as the organisation's per-server limit", () => {
    expect(renderTurnRefusal({ code: "mcp_tool_timeout" })).toBe(
      "An MCP tool did not answer within the time your organisation allows for its server. Try again shortly.",
    )
  })

  it("tells a person whose offline settings expired to reconnect to their organisation", () => {
    expect(renderTurnRefusal({ code: "config_offline_expired" })).toMatch(
      /^This device .*Reconnect to your organisation/,
    )
  })

  it("uses a safe generic message for an unknown code with no message", () => {
    expect(renderTurnRefusal({ code: "advisor_blocked_v9", message: "" })).toBe(TURN_REFUSAL_FALLBACK_TEXT)
    expect(renderTurnRefusal({ code: "turn_failed" })).toBe(TURN_REFUSAL_FALLBACK_TEXT)
  })

  it("cleans the engine's message before showing it", () => {
    expect(renderTurnRefusal({ code: "content_policy_blocked", message: `${ESC}[2Jblocked\u0007` })).toBe("blocked")
  })
})
