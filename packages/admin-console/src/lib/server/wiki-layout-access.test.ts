import { describe, expect, it } from "bun:test"
import { decideWikiLayoutAccess, wikiLoginRedirectTarget } from "./wiki-layout-access"
import { WIKI_ENTITLEMENT_DENY_MESSAGE } from "./wiki-entitlement"

const ENTITLED = { hiveMind: true }
const NOT_ENTITLED = { hiveMind: false }

describe("Enterprise Intelligence layout access", () => {
  it("sends an anonymous visitor to login, not to an entitlement error", () => {
    const access = decideWikiLayoutAccess({ hasSession: false, tenantId: null, features: ENTITLED })
    expect(access.kind).toBe("redirect_login")
  })

  it("sends a session without a tenant to login rather than dereferencing it", () => {
    expect(decideWikiLayoutAccess({ hasSession: true, tenantId: null, features: ENTITLED }).kind).toBe("redirect_login")
    expect(decideWikiLayoutAccess({ hasSession: true, tenantId: undefined, features: ENTITLED }).kind).toBe(
      "redirect_login",
    )
  })

  it("denies an authenticated but unentitled tenant with the entitlement message", () => {
    const access = decideWikiLayoutAccess({ hasSession: true, tenantId: "t1", features: NOT_ENTITLED })
    expect(access.kind).toBe("deny_entitlement")
    expect(access.kind === "deny_entitlement" && access.message).toBe(WIKI_ENTITLEMENT_DENY_MESSAGE)
  })

  it("denies when the licence carries no HiveMind feature at all", () => {
    expect(decideWikiLayoutAccess({ hasSession: true, tenantId: "t1", features: {} }).kind).toBe("deny_entitlement")
  })

  it("admits an authenticated, entitled tenant", () => {
    expect(decideWikiLayoutAccess({ hasSession: true, tenantId: "t1", features: ENTITLED }).kind).toBe("allow")
  })

  it("never lets entitlement alone admit an anonymous visitor", () => {
    for (const features of [ENTITLED, NOT_ENTITLED, {}]) {
      expect(decideWikiLayoutAccess({ hasSession: false, tenantId: "t1", features }).kind).toBe("redirect_login")
    }
  })
})

describe("login redirect preserves where the operator was going", () => {
  it("returns the operator to the page they requested", () => {
    expect(wikiLoginRedirectTarget("/wiki/graph", "")).toBe("/login?returnUrl=%2Fwiki%2Fgraph")
  })

  it("preserves the query string, so a deep-linked section survives login", () => {
    expect(wikiLoginRedirectTarget("/wiki", "?section=finance-policy")).toBe(
      "/login?returnUrl=%2Fwiki%3Fsection%3Dfinance-policy",
    )
  })

  it("encodes the return url so it cannot break out of the query parameter", () => {
    const target = wikiLoginRedirectTarget("/wiki", "?next=https://evil.example/&x=1")
    expect(target.startsWith("/login?returnUrl=")).toBe(true)
    expect(target.slice("/login?returnUrl=".length)).not.toContain("&")
  })
})
