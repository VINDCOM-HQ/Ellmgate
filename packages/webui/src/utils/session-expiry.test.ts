import { describe, expect, it } from "bun:test"
import { isSessionExpiryCode, SessionExpiredError } from "./session-expiry"
import { transportFailureOf } from "./transport-failure"

describe("isSessionExpiryCode", () => {
  it("accepts the gateway sign-in refusal codes", () => {
    for (const code of [
      "unauthorized",
      "token_expired",
      "token_lifetime_exceeded",
      "session_expired",
      "reauthentication_required",
      "invalid_token",
      "invalid_dpop_proof",
      "device_proof_invalid",
    ]) {
      expect(isSessionExpiryCode(code)).toBe(true)
    }
  })

  it("rejects codes where signing in again will not help", () => {
    expect(isSessionExpiryCode("token_untrusted")).toBe(false)
    expect(isSessionExpiryCode("forbidden")).toBe(false)
    expect(isSessionExpiryCode(null)).toBe(false)
    expect(isSessionExpiryCode("401")).toBe(false)
  })

  it("carries the code on a typed error with fixed text", () => {
    const error = new SessionExpiredError("token_expired")
    expect(error.code).toBe("token_expired")
    expect(error.message).not.toContain("token_expired")
  })
})

describe("transportFailureOf", () => {
  it("classifies by error name and class, not message text", () => {
    expect(transportFailureOf(new DOMException("x", "TimeoutError"))).toBe("timeout")
    expect(transportFailureOf(new DOMException("x", "AbortError"))).toBe("timeout")
    expect(transportFailureOf(new TypeError("Failed to fetch"))).toBe("network")
    expect(transportFailureOf(new Error("network timeout abort"))).toBeNull()
    expect(transportFailureOf("timeout")).toBeNull()
  })
})
