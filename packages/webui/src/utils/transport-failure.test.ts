import { describe, expect, it } from "bun:test"
import { fetchFailureEvent, transportFailureOf } from "./transport-failure"

describe("transport failures", () => {
  it("names a network failure and a timeout", () => {
    expect(transportFailureOf(new TypeError("Failed to fetch"))).toBe("network")
    expect(transportFailureOf(new DOMException("timed out", "TimeoutError"))).toBe("timeout")
    expect(transportFailureOf(new Error("other"))).toBeNull()
  })

  it("reports a failed fetch by its kind only", () => {
    expect(fetchFailureEvent(new TypeError("Illegal invocation"), false)).toEqual({
      code: "fetch_failed",
      errorCode: "network",
    })
    expect(fetchFailureEvent(new DOMException("timed out", "TimeoutError"), false)).toEqual({
      code: "fetch_failed",
      errorCode: "timeout",
    })
  })

  it("reports nothing when the caller cancelled the request or the failure is not a transport failure", () => {
    expect(fetchFailureEvent(new DOMException("aborted", "AbortError"), true)).toBeNull()
    expect(fetchFailureEvent(new Error("parse"), false)).toBeNull()
  })
})
