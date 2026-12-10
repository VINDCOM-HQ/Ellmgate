import { describe, it, expect } from "bun:test"
import { ORGANISATION_REFUSAL_TEXT } from "@ellmgate-ai/sdk/refusal-text"
import { classifyToolDenial, denialDetail, denialPolicyDetail, POLICY_DETAIL_SUMMARY } from "./tool-denial"

const SHELL_RULE = `Your organisation's policy does not allow running commands "rm *".`
const AGENT_RULE = "Blocked by this agent's permissions: edit is not allowed."

describe("classifyToolDenial", () => {
  it("returns undefined for an ordinary tool error, whatever its text", () => {
    expect(classifyToolDenial({ failure: "error" })).toBeUndefined()
    expect(classifyToolDenial({})).toBeUndefined()
    expect(classifyToolDenial({ failure: "error", errorMessage: "Organisation Policy Denial" })).toBeUndefined()
  })

  it("labels a user rejection as rejected by you and keeps the person's reason", () => {
    expect(classifyToolDenial({ failure: "permission_rejected" })).toEqual({
      label: "rejected",
      refusal: "rejected",
      caption: "rejected by you",
    })
    expect(
      classifyToolDenial({
        failure: "permission_rejected",
        feedback: "use approach B instead",
        errorMessage:
          "The user rejected permission to use this specific tool call with the following feedback: use approach B instead",
      }),
    ).toEqual({ label: "rejected", refusal: "rejected", caption: "rejected by you", reason: "use approach B instead" })
  })

  it("labels an organisation refusal as blocked by policy and keeps the matched rule only as policy detail", () => {
    for (const failure of ["permission_denied", "policy_denied"] as const) {
      expect(
        classifyToolDenial({
          failure,
          errorMessage: ORGANISATION_REFUSAL_TEXT,
          refusalSource: "organisation",
          policyDetail: SHELL_RULE,
        }),
      ).toEqual({ label: "blocked", refusal: "organisation", caption: "blocked by policy", policyDetail: SHELL_RULE })
    }
    expect(classifyToolDenial({ failure: "policy_denied", refusalSource: "organisation" })).toEqual({
      label: "blocked",
      refusal: "organisation",
      caption: "blocked by policy",
    })
  })

  it("treats a stored refusal with no source as organisation policy and never keeps its message", () => {
    for (const failure of ["permission_denied", "policy_denied"] as const) {
      expect(classifyToolDenial({ failure, errorMessage: SHELL_RULE })).toEqual({
        label: "blocked",
        refusal: "organisation",
        caption: "blocked by policy",
      })
    }
  })

  it("keeps the reason of an agent or built in rule", () => {
    expect(
      classifyToolDenial({ failure: "permission_denied", errorMessage: AGENT_RULE, refusalSource: "agent" }),
    ).toEqual({ label: "blocked", refusal: "policy", caption: "blocked by policy", reason: AGENT_RULE })
    expect(
      classifyToolDenial({
        failure: "permission_denied",
        errorMessage: "Blocked by a built-in rule: this path is protected.",
        refusalSource: "built_in",
      })?.reason,
    ).toBe("Blocked by a built-in rule: this path is protected.")
  })

  it("captions a dismissed question as dismissed, with no reason", () => {
    expect(
      classifyToolDenial({ failure: "question_dismissed", errorMessage: "The user dismissed this question" }),
    ).toEqual({ label: "blocked", refusal: "dismissed", caption: "dismissed" })
  })

  it("cleans and caps a hostile reason and a hostile policy detail", () => {
    const hostile = `\u001b[31m<img src=x onerror=alert(1)>\u001b[0m\u0007 ${"x".repeat(5_000)}`
    const reason =
      classifyToolDenial({ failure: "permission_denied", errorMessage: hostile, refusalSource: "agent" })?.reason ?? ""
    const detail =
      classifyToolDenial({ failure: "policy_denied", refusalSource: "organisation", policyDetail: hostile })
        ?.policyDetail ?? ""
    for (const text of [reason, detail]) {
      expect(text.startsWith("<img src=x onerror=alert(1)> x")).toBe(true)
      expect(text.includes("\u001b")).toBe(false)
      expect(text.endsWith("…")).toBe(true)
      expect(Array.from(text).length).toBeLessThanOrEqual(401)
    }
  })
})

describe("denialDetail", () => {
  it("says whose reason it is", () => {
    expect(
      denialDetail({ label: "blocked", refusal: "policy", caption: "blocked by policy", reason: "not allowed" }),
    ).toBe("Reason: not allowed")
    expect(denialDetail({ label: "rejected", refusal: "rejected", caption: "rejected by you", reason: "use B" })).toBe(
      "Your reason: use B",
    )
    expect(denialDetail({ label: "rejected", refusal: "rejected", caption: "rejected by you" })).toBeUndefined()
  })

  it("gives an organisation refusal only the plain wording, never the rule", () => {
    const denial = {
      label: "blocked",
      refusal: "organisation",
      caption: "blocked by policy",
      policyDetail: SHELL_RULE,
    } as const
    expect(denialDetail(denial)).toBe("Blocked by your organisation's policy.")
    expect(denialPolicyDetail(denial)).toBe(SHELL_RULE)
    expect(POLICY_DETAIL_SUMMARY).toBe("Policy details")
  })

  it("never offers policy detail for a refusal that is not organisation policy", () => {
    expect(
      denialPolicyDetail({
        label: "blocked",
        refusal: "policy",
        caption: "blocked by policy",
        reason: AGENT_RULE,
        policyDetail: SHELL_RULE,
      }),
    ).toBeUndefined()
  })
})
