import { describe, expect, it } from "bun:test"
import { DeviceAuthorization } from "@vindcom/enterprise-core/oidc/device-authorization"
import { RedirectNotForwardable } from "./oidc-loopback-node"
import { SignInFailure } from "./sign-in-failure"

describe("SignInFailure.text", () => {
  it("shows the fixed message when the identity provider offers no device sign-in", () => {
    const error = new DeviceAuthorization.Failed(DeviceAuthorization.MESSAGES.unsupported)
    expect(SignInFailure.text(error)).toBe(DeviceAuthorization.MESSAGES.unsupported)
  })

  it("shows the expired, declined and unreachable device messages", () => {
    for (const message of [
      DeviceAuthorization.MESSAGES.expired,
      DeviceAuthorization.MESSAGES.denied,
      DeviceAuthorization.MESSAGES.unreachable,
    ]) {
      expect(SignInFailure.text(new DeviceAuthorization.Failed(message))).toBe(message)
    }
  })

  it("shows the loopback forwarding message", () => {
    const error = new RedirectNotForwardable()
    expect(SignInFailure.text(error)).toBe(error.message)
  })

  it("keeps the message when the error crossed a boundary as a plain Error", () => {
    expect(SignInFailure.text(new Error(DeviceAuthorization.MESSAGES.unsupported))).toBe(
      DeviceAuthorization.MESSAGES.unsupported,
    )
  })

  it("shows nothing extra when the person cancelled", () => {
    expect(SignInFailure.text(new DeviceAuthorization.Failed(DeviceAuthorization.MESSAGES.cancelled))).toBeNull()
  })

  it("never passes through other error text", () => {
    expect(SignInFailure.text(new Error("token endpoint said: invalid_grant for user@example.com"))).toBeNull()
    expect(SignInFailure.text(new DeviceAuthorization.Failed(DeviceAuthorization.MESSAGES.malformed))).toBeNull()
    expect(SignInFailure.text("not an error")).toBeNull()
  })
})

describe("SignInFailure.logLabel", () => {
  it("logs only the error's class name, never its message", () => {
    const error = new TypeError("invalid_grant: refresh token rt_secret for alex@example.com")
    expect(SignInFailure.logLabel(error)).toBe("TypeError")
  })

  it("logs a fixed label when the name is not a plain identifier", () => {
    const error = new Error("boom")
    error.name = "token rt_secret leaked\nnext line"
    expect(SignInFailure.logLabel(error)).toBe("Error")
    const long = new Error("boom")
    long.name = "A".repeat(65)
    expect(SignInFailure.logLabel(long)).toBe("Error")
  })

  it("logs unknown for anything that is not an Error", () => {
    expect(SignInFailure.logLabel("access_token=abc")).toBe("unknown")
    expect(SignInFailure.logLabel({ message: "secret" })).toBe("unknown")
    expect(SignInFailure.logLabel(undefined)).toBe("unknown")
  })
})

describe("SignInFailure.auditReason", () => {
  it("turns the error class name into a lower snake_case audit reason", () => {
    const error = new Error("boom")
    error.name = "LoopbackPortsBusy"
    expect(SignInFailure.auditReason(error)).toBe("loopback_ports_busy")
    expect(SignInFailure.auditReason(new TypeError("alex@example.com"))).toBe("type_error")
    expect(SignInFailure.auditReason("access_token=abc")).toBe("unknown")
  })
})
