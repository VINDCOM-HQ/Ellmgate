import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { enterpriseIntelligenceSubsections, isNavItemActive, sidebarNav, type SidebarNavItem } from "./sidebar-nav"
import { ENTERPRISE_INTELLIGENCE_NAV } from "./enterprise-intelligence-nav"
import { WIKI_ADMIN_PATHS, isWikiAdminPath } from "./server/wiki-entitlement"

const WIKI_LAYOUT = readFileSync(join(import.meta.dir, "../routes/wiki/+layout.svelte"), "utf8")

const eiItems = sidebarNav.filter((item) => item.section === "enterprise-intelligence")
const accessItems = eiItems.filter((item) => item.subsection === "access-policies")

function active(href: string, url: string): boolean {
  const parsed = new URL(url, "http://localhost")
  return isNavItemActive(href, parsed.pathname, sidebarNav as SidebarNavItem[], parsed.searchParams)
}

describe("enterprise intelligence navigation", () => {
  it("IA: the horizontal Enterprise Intelligence nav is gone from the page shell", () => {
    expect(WIKI_LAYOUT).not.toContain("ei-nav")
    expect(WIKI_LAYOUT).not.toContain("ENTERPRISE_INTELLIGENCE_GROUPS")
    expect(WIKI_LAYOUT).not.toContain("<nav")
  })

  it("IA: every Enterprise Intelligence destination remains reachable from the global sidebar", () => {
    const sidebarPaths = new Set(eiItems.map((item) => item.href.split("?")[0]))
    for (const item of ENTERPRISE_INTELLIGENCE_NAV) {
      expect(`${item.href}:${sidebarPaths.has(item.href)}`).toBe(`${item.href}:true`)
    }
  })

  it("IA: Access & Policies is a sidebar subsection with all six views as children", () => {
    expect(enterpriseIntelligenceSubsections.map((sub) => sub.key)).toContain("access-policies")
    expect(accessItems.map((item) => item.label)).toEqual([
      "People",
      "Departments",
      "Teams & Projects",
      "Capabilities",
      "Advanced Policies",
      "History",
    ])
    for (const item of accessItems) {
      expect(item.href.startsWith("/wiki/policy?view=")).toBe(true)
    }
  })

  it("ACTIVE: exactly one Access & Policies child is active for a given view", () => {
    for (const item of accessItems) {
      const matches = accessItems.filter((candidate) => active(candidate.href, item.href))
      expect(`${item.href}:${matches.length}`).toBe(`${item.href}:1`)
      expect(matches[0]?.href).toBe(item.href)
    }
  })

  it("ACTIVE: a bare /wiki/policy deep link does not light up every child", () => {
    const matches = accessItems.filter((item) => active(item.href, "/wiki/policy"))
    expect(matches).toEqual([])
  })

  it("ACTIVE: an unrelated Enterprise Intelligence page activates no Access & Policies child", () => {
    for (const url of ["/wiki", "/wiki/audit", "/wiki/operations/runtime"]) {
      expect(`${url}:${accessItems.filter((item) => active(item.href, url)).length}`).toBe(`${url}:0`)
    }
    expect(active("/wiki/audit", "/wiki/audit")).toBe(true)
  })

  it("ENTITLEMENT: every Access & Policies child path is covered by the HiveMind deny contract", () => {
    for (const item of accessItems) {
      const pathname = item.href.split("?")[0]!
      expect(`${item.href}:${WIKI_ADMIN_PATHS.includes(pathname)}`).toBe(`${item.href}:true`)
      expect(`${item.href}:${isWikiAdminPath(item.href)}`).toBe(`${item.href}:true`)
    }
  })

  it("ENTITLEMENT: a non-Enterprise-Intelligence path is not swept into the deny contract", () => {
    expect(isWikiAdminPath("/personas")).toBe(false)
    expect(WIKI_ADMIN_PATHS.includes("/personas")).toBe(false)
  })

  it("A11Y: children carry resolvable icons and distinct labels", () => {
    const labels = accessItems.map((item) => item.label)
    expect(new Set(labels).size).toBe(labels.length)
    for (const item of accessItems) {
      expect(`${item.label}:${typeof item.icon === "string" && item.icon.length > 0}`).toBe(`${item.label}:true`)
    }
  })
})
