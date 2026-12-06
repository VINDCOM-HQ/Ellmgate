import { describe, expect, it } from "bun:test"
import { GatewayRequestError } from "@/api/gateway-client"
import { GatewayUrlMissingError } from "@/config/gateway-url"
import { GatewayFailureError } from "./gateway-failure"
import { SessionExpiredError } from "./session-expiry"
import { boundaryClientEvent, extractBoundaryErrorMessage, summariseBoundaryError } from "./summarise-boundary-error"

describe("extractBoundaryErrorMessage", () => {
  it("reads Error.message", () => {
    expect(extractBoundaryErrorMessage(new Error("Failed to fetch"))).toBe("Failed to fetch")
  })

  it("reads string errors", () => {
    expect(extractBoundaryErrorMessage("network down")).toBe("network down")
  })
})

describe("summariseBoundaryError", () => {
  it("maps a fetch transport failure to a gateway-unreachable summary", () => {
    const summary = summariseBoundaryError(new TypeError("Failed to fetch"), {
      gatewayUrl: "http://localhost:8787",
    })
    expect(summary.title).toBe("Can't reach the gateway")
    expect(summary.description).toContain("localhost:8787")
    expect(summary.description).toContain("not responding")
    expect(summary.headline).toBe("Connection failed")
    expect(summary.detail).toBeNull()
  })

  it("maps typed gateway transport failures to the unreachable summary", () => {
    expect(summariseBoundaryError(new GatewayFailureError("gateway_unreachable")).title).toBe("Can't reach the gateway")
    expect(summariseBoundaryError(new GatewayFailureError("gateway_no_response")).title).toBe("Can't reach the gateway")
    expect(summariseBoundaryError(new DOMException("x", "TimeoutError")).title).toBe("Can't reach the gateway")
  })

  it("includes raw detail only when asked for development", () => {
    const summary = summariseBoundaryError(new TypeError("Failed to fetch"), {
      gatewayUrl: "http://localhost:8787",
      includeDetail: true,
    })
    expect(summary.detail).toBe("Failed to fetch")
  })

  it("handles missing gateway env configuration by error class", () => {
    const summary = summariseBoundaryError(new GatewayUrlMissingError("VITE_ELLMGATE_GATEWAY_URL is not set."))
    expect(summary.title).toBe("Gateway not configured")
    expect(summary.headline).toBe("Missing gateway URL")
    expect(summary.sessionExpired).toBe(false)
  })

  it("flags a gateway sign-in refusal code as an expired session", () => {
    const summary = summariseBoundaryError(new GatewayRequestError(401, "not authorised", "token_expired"))
    expect(summary.title).toBe("Session expired")
    expect(summary.sessionExpired).toBe(true)
  })

  it("flags a typed session expiry as an expired session", () => {
    expect(summariseBoundaryError(new SessionExpiredError("unauthorized")).sessionExpired).toBe(true)
    expect(summariseBoundaryError(new GatewayFailureError("token_expired")).sessionExpired).toBe(true)
  })

  it("treats a 403 as forbidden, not an expired session (no logout loop)", () => {
    const summary = summariseBoundaryError(new GatewayRequestError(403, "not authorised", "forbidden"))
    expect(summary.title).toBe("Access denied")
    expect(summary.sessionExpired).toBe(false)
    expect(summary.action).toBe("reload")
  })

  it("never classifies by message text", () => {
    expect(summariseBoundaryError(new Error("commands failed: 401 unauthenticated")).sessionExpired).toBe(false)
    expect(summariseBoundaryError(new Error("Failed to fetch")).title).toBe("Something went wrong")
    expect(summariseBoundaryError(new Error("VITE_ELLMGATE_GATEWAY_URL is not set")).title).toBe("Something went wrong")
  })

  it("never renders raw error text as the headline", () => {
    const summary = summariseBoundaryError(new Error("relation sessions does not exist at db.rs:42"))
    expect(summary.headline).toBe("Unexpected error")
    expect(summary.detail).toBeNull()
    expect(JSON.stringify(summary)).not.toContain("db.rs")
  })

  it("does not flag an untrusted token as an expired session", () => {
    expect(summariseBoundaryError(new GatewayRequestError(401, "x", "token_untrusted")).sessionExpired).toBe(false)
  })

  it("offers sign in, without signing out automatically, for any other 401", () => {
    const summary = summariseBoundaryError(new GatewayRequestError(401, "x", "token_untrusted"))
    expect(summary.title).toBe("Sign in required")
    expect(summary.action).toBe("sign_in")
    expect(summary.sessionExpired).toBe(false)
  })

  it.each([
    [400, "Bad request"],
    [404, "Not found"],
    [405, "Action not allowed"],
    [409, "Something changed"],
    [413, "Request too large"],
    [429, "Too many requests"],
    [500, "Something went wrong"],
    [502, "Service error"],
    [503, "Service unavailable"],
    [504, "Request timed out"],
  ])("titles a gateway %p as %p without the gateway's text or address", (status, title) => {
    const summary = summariseBoundaryError(new GatewayRequestError(status, "upstream db.internal:5432 said no", null), {
      gatewayUrl: "https://gateway.corp.example",
    })
    expect(summary.title).toBe(title)
    expect(summary.headline).toBe(`Error ${status}`)
    expect(JSON.stringify(summary)).not.toContain("db.internal")
    expect(JSON.stringify(summary)).not.toContain("gateway.corp.example")
  })
})

describe("boundaryClientEvent", () => {
  it("reports an unreachable gateway under its own code", () => {
    expect(boundaryClientEvent(new TypeError("Failed to fetch"))).toEqual({
      code: "gateway_unreachable",
      errorCode: "network",
    })
    expect(boundaryClientEvent(new GatewayFailureError("gateway_no_response"))).toEqual({
      code: "gateway_unreachable",
      errorCode: "gateway_no_response",
    })
  })

  it("reports every other boundary failure by its kind and never its message", () => {
    expect(boundaryClientEvent(new GatewayUrlMissingError("VITE_ELLMGATE_GATEWAY_URL is not set"))).toEqual({
      code: "boundary_error",
      errorCode: "config",
    })
    expect(boundaryClientEvent(new SessionExpiredError("session_expired"))).toEqual({
      code: "boundary_error",
      errorCode: "session_expired",
    })
    expect(boundaryClientEvent(new GatewayRequestError(503, "upstream said ada@corp.example", null))).toEqual({
      code: "boundary_error",
      errorCode: "server_error",
    })
    expect(boundaryClientEvent(new RangeError("Invalid array length at secret.ts"))).toEqual({
      code: "boundary_error",
      errorCode: "range_error",
    })
    expect(boundaryClientEvent(new Error("ada@corp.example"))).toEqual({
      code: "boundary_error",
      errorCode: "unexpected",
    })
    expect(boundaryClientEvent("a string")).toEqual({ code: "boundary_error", errorCode: "unexpected" })
  })
})
