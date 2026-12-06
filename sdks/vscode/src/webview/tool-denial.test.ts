import { describe, it, expect } from "bun:test"
import { classifyToolDenial, denialDetail } from "./tool-denial"

describe("classifyToolDenial", () => {
  it("returns undefined for an ordinary tool error, whatever its text", () => {
    expect(classifyToolDenial("error")).toBeUndefined()
    expect(classifyToolDenial(undefined)).toBeUndefined()
    expect(classifyToolDenial("error", undefined, "Organisation Policy Denial")).toBeUndefined()
  })

  it("labels a user rejection as rejected by you and keeps the person's reason", () => {
    expect(classifyToolDenial("permission_rejected")).toEqual({ label: "rejected", caption: "rejected by you" })
    expect(
      classifyToolDenial(
        "permission_rejected",
        "use approach B instead",
        "The user rejected permission to use this specific tool call with the following feedback: use approach B instead",
      ),
    ).toEqual({ label: "rejected", caption: "rejected by you", reason: "use approach B instead" })
  })

  it("labels a permission or policy refusal as blocked by policy with the engine's reason", () => {
    for (const failure of ["permission_denied", "policy_denied"] as const) {
      expect(classifyToolDenial(failure, undefined, "Organisation Policy Denial")).toEqual({
        label: "blocked",
        caption: "blocked by policy",
        reason: "Organisation Policy Denial",
      })
    }
    expect(classifyToolDenial("policy_denied")).toEqual({ label: "blocked", caption: "blocked by policy" })
  })

  it("captions a dismissed question as dismissed, with no reason", () => {
    expect(classifyToolDenial("question_dismissed", undefined, "The user dismissed this question")).toEqual({
      label: "blocked",
      caption: "dismissed",
    })
  })

  it("cleans and caps a hostile reason", () => {
    const hostile = `\u001b[31m<img src=x onerror=alert(1)>\u001b[0m\u0007 ${"x".repeat(5_000)}`
    const reason = classifyToolDenial("policy_denied", undefined, hostile)?.reason ?? ""
    expect(reason.startsWith("<img src=x onerror=alert(1)> x")).toBe(true)
    expect(reason.includes("\u001b")).toBe(false)
    expect(reason.endsWith("…")).toBe(true)
    expect(Array.from(reason).length).toBeLessThanOrEqual(401)
  })
})

describe("denialDetail", () => {
  it("says whose reason it is", () => {
    expect(denialDetail({ label: "blocked", caption: "blocked by policy", reason: "not allowed" })).toBe(
      "Reason: not allowed",
    )
    expect(denialDetail({ label: "rejected", caption: "rejected by you", reason: "use B" })).toBe("Your reason: use B")
    expect(denialDetail({ label: "rejected", caption: "rejected by you" })).toBeUndefined()
  })
})
