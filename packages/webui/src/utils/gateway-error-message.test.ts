import { describe, expect, it } from "bun:test"
import { CONTEXT_OVERFLOW_MESSAGE } from "./context-governance"
import { messageFromError } from "./gateway-error-message"
import { GATEWAY_FAILURE_MESSAGES, GatewayFailureError } from "./gateway-failure"

describe("messageFromError", () => {
  it("maps the context overflow code to the friendly message", () => {
    expect(messageFromError(new Error("context_length_exceeded"))).toBe(CONTEXT_OVERFLOW_MESSAGE)
  })

  it("keeps the existing mappings", () => {
    expect(messageFromError(new Error("sse_http_400"))).toContain("The request was rejected")
    expect(messageFromError(new Error("sse_http_502"))).toBe("Chat request failed. Please try again.")
    expect(messageFromError(new Error("plain"))).toBe("plain")
    expect(messageFromError("text")).toBe("text")
    expect(messageFromError(42)).toBe("Request failed")
  })
})

describe("messageFromError gateway failures", () => {
  it("shows the fixed message for a classified gateway failure", () => {
    expect(messageFromError(new GatewayFailureError("provider_timeout"))).toBe(
      GATEWAY_FAILURE_MESSAGES.provider_timeout,
    )
    expect(messageFromError(new GatewayFailureError("token_untrusted"))).toBe(GATEWAY_FAILURE_MESSAGES.token_untrusted)
  })

  it("never shows raw transport codes", () => {
    expect(messageFromError(new Error("sse_idle_timeout"))).toBe(GATEWAY_FAILURE_MESSAGES.gateway_stalled)
    expect(messageFromError(new Error("sse_no_body"))).toBe(GATEWAY_FAILURE_MESSAGES.gateway_unreachable)
  })
})

describe("messageFromError programming errors", () => {
  it("does not disguise an unrelated TypeError as a lost connection", () => {
    expect(messageFromError(new TypeError("Cannot read properties of undefined"))).toBe(
      "Cannot read properties of undefined",
    )
  })
})
