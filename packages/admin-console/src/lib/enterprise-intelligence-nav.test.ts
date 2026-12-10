import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  ENTERPRISE_INTELLIGENCE_GROUPS,
  ENTERPRISE_INTELLIGENCE_NAV,
  isEnterpriseIntelligenceNavActive,
  visibleEnterpriseIntelligenceNav,
} from "./enterprise-intelligence-nav"

describe("Enterprise Intelligence section navigation", () => {
  it("only lists routes the Enterprise extension mount serves", () => {
    const mountPage = join(
      (import.meta as ImportMeta & { dir: string }).dir,
      "../routes/[...enterprisePath]/+page.svelte",
    )
    expect(existsSync(mountPage)).toBe(true)
    for (const item of ENTERPRISE_INTELLIGENCE_NAV) {
      expect(`${item.href}:${License.enterpriseNavRouteFor(item.href) !== null}`).toBe(`${item.href}:true`)
    }
  })

  it("assigns every item to a declared group", () => {
    const groups = new Set(ENTERPRISE_INTELLIGENCE_GROUPS.map((group) => group.key))
    for (const item of ENTERPRISE_INTELLIGENCE_NAV) {
      expect(`${item.href}:${groups.has(item.group)}`).toBe(`${item.href}:true`)
    }
  })

  it("hides admin-only surfaces from non-admins instead of failing after the click", () => {
    const visible = visibleEnterpriseIntelligenceNav(false).map((item) => item.href)
    expect(visible).not.toContain("/wiki/review")
    expect(visible).not.toContain("/wiki/audit")
    expect(visible).toContain("/wiki")
    expect(visible).toContain("/wiki/graph")
  })

  it("shows every surface to an admin", () => {
    expect(visibleEnterpriseIntelligenceNav(true).length).toBe(ENTERPRISE_INTELLIGENCE_NAV.length)
  })

  it("marks exactly the surfaces that hard-403 for non-admins as admin-only", () => {
    const adminOnly = ENTERPRISE_INTELLIGENCE_NAV.filter((item) => item.adminOnly).map((item) => item.href)
    expect(adminOnly.sort()).toEqual(["/wiki/audit", "/wiki/review"])
  })
})

describe("active-route matching", () => {
  it("treats the Wiki root as active only on the root itself", () => {
    expect(isEnterpriseIntelligenceNavActive("/wiki", "/wiki")).toBe(true)
    expect(isEnterpriseIntelligenceNavActive("/wiki", "/wiki/graph")).toBe(false)
  })

  it("keeps a child route active on its own nested paths", () => {
    expect(isEnterpriseIntelligenceNavActive("/wiki/graph", "/wiki/graph")).toBe(true)
    expect(isEnterpriseIntelligenceNavActive("/wiki/audit", "/wiki/audit/detail")).toBe(true)
  })

  it("does not treat a prefix collision as active", () => {
    expect(isEnterpriseIntelligenceNavActive("/wiki/policy", "/wiki/policy-archive")).toBe(false)
  })

  it("does not mark a sibling active", () => {
    expect(isEnterpriseIntelligenceNavActive("/wiki/review", "/wiki/audit")).toBe(false)
  })
})
