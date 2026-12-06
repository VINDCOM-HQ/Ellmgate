import { describe, it, expect } from "bun:test"
import { classifyToolDenial } from "./tool-denial"

describe("classifyToolDenial", () => {
  it("returns undefined for an ordinary tool error, whatever its text", () => {
    expect(classifyToolDenial("error")).toBeUndefined()
    expect(classifyToolDenial(undefined)).toBeUndefined()
  })

  it("labels a user rejection as rejected and keeps its feedback", () => {
    expect(classifyToolDenial("permission_rejected")).toEqual({ label: "rejected" })
    expect(classifyToolDenial("permission_rejected", "use approach B instead")).toEqual({
      label: "rejected",
      feedback: "use approach B instead",
    })
  })

  it("labels a permission, policy or dismissed question refusal as blocked", () => {
    for (const failure of ["permission_denied", "policy_denied", "question_dismissed"] as const) {
      expect(classifyToolDenial(failure)?.label).toBe("blocked")
    }
  })
})
