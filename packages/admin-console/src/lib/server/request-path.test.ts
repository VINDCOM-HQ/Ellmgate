import { describe, expect, it } from "bun:test"
import {
  decideRequestPath,
  hasEncodedPathDelimiter,
  isGuardedPath,
  isInternalPath,
  requiresCsrfCheck,
  routedPathOf,
  routingPathname,
} from "#lib/server/request-path.ts"

describe("routingPathname", () => {
  it("decodes the way the SvelteKit router does, leaving encoded slashes and percent signs alone", () => {
    expect(routingPathname("/%61pi/v1/models")).toBe("/api/v1/models")
    expect(routingPathname("/api/v1/x%2Fy")).toBe("/api/v1/x%2Fy")
    expect(routingPathname("/api/v1/x%252F")).toBe("/api/v1/x%252F")
    expect(routingPathname("/api/v1/caf%C3%A9")).toBe("/api/v1/café")
  })

  it("never resolves dot segments or collapses slashes the router would not", () => {
    expect(routingPathname("/api/v1/models/x/../y")).toBe("/api/v1/models/x/../y")
    expect(routingPathname("/api//v1/models")).toBe("/api//v1/models")
  })

  it("returns null for malformed percent sequences", () => {
    expect(routingPathname("/api/v1/models%E0%A4%A")).toBeNull()
  })
})

describe("hasEncodedPathDelimiter", () => {
  it("detects encoded slash, backslash and dot in either case", () => {
    for (const raw of ["/a%2Fb", "/a%2fb", "/a%5Cb", "/a%5cb", "/a%2Eb", "/a%2eb"]) {
      expect(hasEncodedPathDelimiter(raw)).toBe(true)
    }
    expect(hasEncodedPathDelimiter("/api/v1/models/abc-123")).toBe(false)
    expect(hasEncodedPathDelimiter("/api/v1/x%20y")).toBe(false)
  })
})

describe("decideRequestPath", () => {
  it("rejects guarded API paths that carry encoded delimiters", () => {
    for (const raw of [
      "/api/v1/agents/x%2F..%2F..%2F..%2Fauth%2Flogout",
      "/%61pi/v1/agents/x%2Fy",
      "/api/v1/agents/x%5C..",
      "/api/v1/agents/x%2e",
    ]) {
      expect(decideRequestPath(raw)).toEqual({
        kind: "reject",
        status: 400,
        error: "Encoded path delimiters are not allowed",
      })
    }
  })

  it("rejects malformed percent encoding", () => {
    expect(decideRequestPath("/api/v1/x%E0%A4%A")).toEqual({
      kind: "reject",
      status: 400,
      error: "Malformed request path",
    })
  })

  it("routes everything else on the router's decoded pathname", () => {
    expect(decideRequestPath("/api/v1/browser-sessions/current")).toEqual({
      kind: "route",
      pathname: "/api/v1/browser-sessions/current",
    })
    expect(decideRequestPath("/%61pi/v1/models")).toEqual({ kind: "route", pathname: "/api/v1/models" })
    expect(decideRequestPath("/settings/a%2Fb")).toEqual({ kind: "route", pathname: "/settings/a%2Fb" })
  })
})

describe("service-to-service paths", () => {
  it("guards /internal and rejects encoded delimiters there", () => {
    expect(isInternalPath("/internal/v1/gateway/license")).toBe(true)
    expect(isInternalPath("/internals/v1")).toBe(false)
    expect(isInternalPath("/api/v1/internal/gateway/license")).toBe(false)
    expect(isGuardedPath("/internal/v1/gateway/license")).toBe(true)
    expect(isGuardedPath("/internal/v1/extension-service/status")).toBe(true)
    expect(requiresCsrfCheck("/internal/v1/gateway/audit-events", "POST")).toBe(true)
    expect(requiresCsrfCheck("/internal/v1/gateway/session-exports/x", "DELETE")).toBe(true)
    expect(requiresCsrfCheck("/internal/v1/gateway/license", "GET")).toBe(false)
    expect(decideRequestPath("/internal/v1/gateway/personas/a%2Fb")).toEqual({
      kind: "reject",
      status: 400,
      error: "Encoded path delimiters are not allowed",
    })
  })
})

describe("guarded paths and CSRF", () => {
  it("guards the assistant session mutations with the double-submit check", () => {
    expect(isGuardedPath("/api/v1/assistant/sessions")).toBe(true)
    expect(isGuardedPath("/api/v1/assistant/events")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/assistant/sessions", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/assistant/sessions/00000000-0000-4000-8000-000000000001/turns", "POST")).toBe(
      true,
    )
    expect(requiresCsrfCheck("/api/v1/assistant/events", "GET")).toBe(false)
  })

  it("does not treat an encoded traversal as the exempt logout path", () => {
    expect(requiresCsrfCheck("/api/v1/agents/x%2F..%2F..%2Fbrowser-sessions%2Fcurrent", "DELETE")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessions/current", "DELETE")).toBe(false)
  })
})

describe("decideRequestPath control characters", () => {
  it.each([
    "/api/v1/users/%00",
    "/api/v1/models%00.json",
    "/settings/%00",
    "/api/v1/x%2500%00",
    "/api/v1/users/%0A",
    "/api/v1/users/a%0D%0Ab",
    "/api/v1/users/%09",
    "/api/v1/users/%1F",
    "/api/v1/users/%7F",
    "/settings/%1b",
  ])("rejects %p with 400", (raw) => {
    expect(decideRequestPath(raw)).toEqual({ kind: "reject", status: 400, error: "Control characters are not allowed" })
  })

  it("still routes a literal %2500, which decodes to the text %00 rather than a null byte", () => {
    expect(decideRequestPath("/settings/%2500")).toEqual({ kind: "route", pathname: "/settings/%2500" })
  })

  it("routes printable characters at the edges of the control ranges", () => {
    expect(decideRequestPath("/api/v1/users/%20~")).toEqual({ kind: "route", pathname: "/api/v1/users/ ~" })
  })
})

describe("routedPathOf", () => {
  it("answers the pathname the router sees", () => {
    expect(routedPathOf(new Request("http://console.test/api/v1/device/bot-host/turn-%63onfig"))).toBe(
      "/api/v1/device/bot-host/turn-config",
    )
  })

  it("answers null for a path the hook refuses", () => {
    expect(routedPathOf(new Request("http://console.test/api/v1/device/bot-host/turn-config%0A"))).toBeNull()
    expect(routedPathOf(new Request("http://console.test/api/v1/device/%E0%A4%A"))).toBeNull()
  })
})
