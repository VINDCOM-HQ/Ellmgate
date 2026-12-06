import { describe, expect, it } from "bun:test"
import { loginFailureEvent } from "../src/enterprise-audit"

describe("loginFailureEvent", () => {
  it("records a typed sign-in failure code", () => {
    expect(loginFailureEvent("ports_busy")).toEqual({ action: "login_failure", failure: "ports_busy" })
  })

  it("records an unrecognised failure as null rather than free text", () => {
    expect(loginFailureEvent("unknown")).toEqual({ action: "login_failure", failure: null })
  })
})
