import { describe, expect, it } from "bun:test"
import { CrossSiteRequestPolicy } from "./cross-site-request-policy"

const SELF = "https://console.example"

function decide(input: Partial<CrossSiteRequestPolicy.Input>): CrossSiteRequestPolicy.Verdict {
  return CrossSiteRequestPolicy.decide({
    method: "POST",
    pathname: "/settings",
    secFetchSite: null,
    origin: null,
    selfOrigins: [SELF],
    hasConsoleCookie: true,
    ...input,
  })
}

describe("CrossSiteRequestPolicy.decide", () => {
  it("never affects safe methods", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(decide({ method, secFetchSite: "cross-site", origin: "https://evil.example" })).toEqual({
        kind: "allow",
      })
    }
  })

  it("exempts exactly the OAuth endpoints that authenticate by their own credentials", () => {
    for (const pathname of ["/api/oidc/token", "/api/oidc/authorize-challenge", "/api/oidc/webui/token"]) {
      expect(decide({ pathname, origin: "https://evil.example", secFetchSite: "cross-site" })).toEqual({
        kind: "allow",
      })
      expect(decide({ pathname })).toEqual({ kind: "allow" })
    }
    for (const pathname of ["/api/oidc/token/", "/api/oidc/tokens", "/api/oidc/jwks", "/login", "/api/oidc"]) {
      expect(decide({ pathname, origin: "https://evil.example" }).kind, pathname).toBe("refuse")
    }
  })

  it("refuses a cross-site page form action, with or without a cookie, and allows a same-origin one", () => {
    expect(decide({ secFetchSite: "cross-site", origin: "https://evil.example" })).toEqual({
      kind: "refuse",
      reason: "cross_site",
    })
    expect(decide({ hasConsoleCookie: false, origin: "https://evil.example" })).toEqual({
      kind: "refuse",
      reason: "foreign_origin",
    })
    expect(decide({})).toEqual({ kind: "refuse", reason: "no_origin_evidence" })
    expect(decide({ secFetchSite: "same-origin" })).toEqual({ kind: "allow" })
    expect(decide({ origin: SELF })).toEqual({ kind: "allow" })
  })

  it("prefers Sec-Fetch-Site and accepts only same-origin, never same-site or none", () => {
    for (const site of ["same-site", "none", "cross-site"]) {
      expect(decide({ secFetchSite: site, origin: SELF }).kind, site).toBe("refuse")
    }
    expect(decide({ secFetchSite: " Same-Origin " }).kind).toBe("allow")
  })

  it("refuses the opaque null origin and a lookalike origin", () => {
    for (const origin of ["null", "https://console.example.evil.example", "http://console.example", `${SELF}:443x`]) {
      expect(decide({ origin }).kind, origin).toBe("refuse")
    }
  })

  it("checks cookie-bearing API writes and leaves bearer-only API writes alone", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(decide({ method, pathname: "/api/v1/users", origin: "https://evil.example" }).kind).toBe("refuse")
      expect(decide({ method, pathname: "/api/v1/users" }).kind).toBe("refuse")
      expect(decide({ method, pathname: "/api/v1/users", hasConsoleCookie: false }).kind).toBe("allow")
      expect(decide({ method, pathname: "/api/v1/users", origin: SELF }).kind).toBe("allow")
    }
    expect(decide({ pathname: "/internal/v1/gateway/x", hasConsoleCookie: false }).kind).toBe("allow")
  })
})

describe("CrossSiteRequestPolicy.selfOrigins", () => {
  it("is the configured console origin and the request's own origin, deduplicated", () => {
    expect(CrossSiteRequestPolicy.selfOrigins("https://console.example/admin/", "https://console.example")).toEqual([
      "https://console.example",
    ])
    expect(CrossSiteRequestPolicy.selfOrigins("not a url", "http://localhost")).toEqual(["http://localhost"])
    expect(CrossSiteRequestPolicy.selfOrigins(undefined, "http://localhost")).toEqual(["http://localhost"])
  })
})
