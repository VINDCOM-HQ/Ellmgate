import { describe, expect, it } from "bun:test"
import { enrolmentRefusalOf, enrolmentRefusalText } from "./enrolment-refusal"

function reply(code: string, status: number, consoleHost?: string): string {
  return JSON.stringify({
    error: { code, message: "engine text", status, ...(consoleHost ? { details: { consoleHost } } : {}) },
  })
}

describe("enrolmentRefusalOf", () => {
  it("says a device enrolled with another deployment names that console", () => {
    const refusal = enrolmentRefusalOf(409, reply("deployment_mismatch", 409, "localhost:5000"))
    expect(refusal).toEqual({ reason: "other_deployment", consoleHost: "localhost:5000" })
    expect(refusal && enrolmentRefusalText(refusal)).toBe(
      "This device is enrolled with a different Ellmgate deployment (localhost:5000). Ask your IT administrator to re-enrol it for this organisation.",
    )
  })

  it("explains a console that does not recognise the device", () => {
    const refusal = enrolmentRefusalOf(409, reply("device_not_recognised", 409, "console.example.com"))
    expect(refusal).toEqual({ reason: "device_not_recognised", consoleHost: "console.example.com" })
    expect(refusal && enrolmentRefusalText(refusal)).toContain(
      "The admin console at console.example.com does not recognise this device's enrolment.",
    )
  })

  it("explains a revoked device", () => {
    const refusal = enrolmentRefusalOf(403, reply("enrollment_revoked", 403, "console.example.com"))
    expect(refusal && enrolmentRefusalText(refusal)).toContain(
      "revoked this device's enrolment with console.example.com",
    )
  })

  it("never names a console host that is not a plain host", () => {
    expect(enrolmentRefusalOf(409, reply("deployment_mismatch", 409, "evil host/<script>"))).toEqual({
      reason: "other_deployment",
    })
  })

  it("leaves every other refusal to the existing handling", () => {
    expect(enrolmentRefusalOf(409, reply("identity_changed", 409))).toBeNull()
    expect(enrolmentRefusalOf(401, reply("session_expired", 401))).toBeNull()
    expect(enrolmentRefusalOf(409, "not json")).toBeNull()
    expect(enrolmentRefusalOf(409, reply("deployment_mismatch", 403))).toBeNull()
  })
})
