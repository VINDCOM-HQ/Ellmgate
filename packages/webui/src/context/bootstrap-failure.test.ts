import { describe, expect, it } from "bun:test"
import { DeviceBootstrapUnreachableError } from "@vindcom/platform-core/api/device-bootstrap"
import {
  BootstrapRefusal,
  bootstrapClientEvent,
  bootstrapFailureOf,
  summariseBootstrapFailure,
} from "./bootstrap-failure"

describe("bootstrap failure summary", () => {
  it("takes the status and code from the refusal, never from text", () => {
    const failure = bootstrapFailureOf(new BootstrapRefusal(429, "rate_limited"))
    expect(failure).toEqual({ status: 429, code: "rate_limited", unreachable: false })
    const summary = summariseBootstrapFailure(failure)
    expect(summary.status).toBe(429)
    expect(summary.headline).toBe("Rate limit exceeded")
    expect(summary.detail).toBe("Error code: rate_limited")
  })

  it("ignores digits and bodies inside an error message", () => {
    const failure = bootstrapFailureOf(new Error('upstream said 503 {"error":{"message":"leak"}}'))
    expect(failure).toEqual({ status: null, code: null, unreachable: false })
    const summary = summariseBootstrapFailure(failure)
    expect(summary.status).toBeNull()
    expect(summary.headline).toBe("Unexpected error")
    expect(JSON.stringify(summary)).not.toContain("leak")
  })

  it("reads a fetch failure as unreachable", () => {
    const summary = summariseBootstrapFailure(bootstrapFailureOf(new TypeError("Failed to fetch")))
    expect(summary.headline).toBe("Can't reach the Admin Console")
  })

  it("names the closed refusal codes the console sends", () => {
    const headline = (status: number, code: string) =>
      summariseBootstrapFailure(bootstrapFailureOf(new BootstrapRefusal(status, code))).headline
    expect(headline(403, "account_suspended")).toBe("Account suspended")
    expect(headline(403, "enrolled_device_required")).toBe("Enrolled device required")
    expect(headline(401, "device_proof_failed")).toBe("Enrolled device required")
    expect(headline(403, "license_required")).toBe("Licence required")
    expect(headline(401, "session_expired")).toBe("Session expired")
    expect(headline(401, "reauthentication_required")).toBe("Session expired")
    expect(headline(429, "rate_limited")).toBe("Rate limit exceeded")
  })

  it("never shows a code outside the closed vocabulary", () => {
    const summary = summariseBootstrapFailure(bootstrapFailureOf(new BootstrapRefusal(403, "ada_corp_example")))
    expect(summary.headline).toBe("Not authorised")
    expect(summary.detail).toBeNull()
  })

  it("reads the typed unreachable bootstrap error as unreachable", () => {
    const failure = bootstrapFailureOf(new DeviceBootstrapUnreachableError("timeout"))
    expect(failure).toEqual({ status: null, code: null, unreachable: true })
  })

  it("reports a bootstrap failure with a closed error code only", () => {
    expect(bootstrapClientEvent(bootstrapFailureOf(new BootstrapRefusal(403, "account_suspended")))).toEqual({
      code: "bootstrap_failed",
      errorCode: "account_suspended",
    })
    expect(bootstrapClientEvent(bootstrapFailureOf(new TypeError("Failed to fetch")))).toEqual({
      code: "bootstrap_failed",
      errorCode: "unreachable",
    })
    expect(bootstrapClientEvent(bootstrapFailureOf(new BootstrapRefusal(502, "ada_corp_example")))).toEqual({
      code: "bootstrap_failed",
      errorCode: "server_error",
    })
    expect(bootstrapClientEvent(bootstrapFailureOf(new BootstrapRefusal(400, null)))).toEqual({
      code: "bootstrap_failed",
      errorCode: "client_error",
    })
    expect(bootstrapClientEvent(bootstrapFailureOf(new Error("contract")))).toEqual({
      code: "bootstrap_failed",
      errorCode: "unexpected",
    })
  })

  it("has a fixed summary when nothing failed yet", () => {
    expect(summariseBootstrapFailure(null).headline).toBe("Unknown error")
  })
})
