import { describe, expect, it } from "bun:test"
import { enterpriseFeatureAccessForHref, sidebarNav } from "../sidebar-nav"
import { ENTERPRISE_INTELLIGENCE_NAV } from "../enterprise-intelligence-nav"
import {
  WIKI_ADMIN_PATHS,
  WIKI_ENTITLEMENT_DENY_MESSAGE,
  isWikiAdminPath,
  wikiFeatureAllowed,
  wikiLayoutDenyReason,
} from "./wiki-entitlement"

describe("wiki Community / unentitled deny contract", () => {
  it("denies wiki layout without tenant session", () => {
    expect(
      wikiLayoutDenyReason({
        hasTenantSession: false,
        features: { hiveMind: true },
      }),
    ).toBe(WIKI_ENTITLEMENT_DENY_MESSAGE)
  })

  it("denies wiki layout for Community / missing hiveMind feature", () => {
    expect(
      wikiLayoutDenyReason({
        hasTenantSession: true,
        features: {},
      }),
    ).toBe(WIKI_ENTITLEMENT_DENY_MESSAGE)
    expect(
      wikiLayoutDenyReason({
        hasTenantSession: true,
        features: { hiveMind: false },
      }),
    ).toBe(WIKI_ENTITLEMENT_DENY_MESSAGE)
    expect(wikiFeatureAllowed({})).toBe(false)
  })

  it("allows wiki layout only when hiveMind is entitled", () => {
    expect(
      wikiLayoutDenyReason({
        hasTenantSession: true,
        features: { hiveMind: true },
      }),
    ).toBeNull()
    expect(wikiFeatureAllowed({ hiveMind: true })).toBe(true)
  })

  it("covers all Enterprise Intelligence wiki admin paths", () => {
    for (const item of ENTERPRISE_INTELLIGENCE_NAV) {
      expect(`${item.href}:${WIKI_ADMIN_PATHS.includes(item.href)}`).toBe(`${item.href}:true`)
    }
    expect(WIKI_ADMIN_PATHS).toContain("/wiki/settings")
    for (const href of WIKI_ADMIN_PATHS) {
      expect(isWikiAdminPath(href)).toBe(true)
      if (href === "/wiki/settings") continue
      const nav = sidebarNav.find((item) => item.href === href || (item.href.split("?")[0] ?? item.href) === href)
      expect(`${href}:${nav?.section}`).toBe(`${href}:enterprise-intelligence`)
      expect(enterpriseFeatureAccessForHref({ hiveMind: "needs_enterprise" }, href)).toBe("needs_enterprise")
      expect(enterpriseFeatureAccessForHref({ hiveMind: "available" }, href)).toBe("available")
    }
  })

  it("treats nested wiki page routes as wiki admin surface", () => {
    expect(isWikiAdminPath("/wiki/some-page")).toBe(true)
    expect(isWikiAdminPath("/wiki/settings?tab=ops")).toBe(true)
    expect(isWikiAdminPath("/sessions")).toBe(false)
  })
})
