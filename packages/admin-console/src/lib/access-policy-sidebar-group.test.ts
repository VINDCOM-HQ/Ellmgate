import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  buildInitialExpandedSubsections,
  configSubsections,
  enterpriseIntelligenceSubsections,
  expandedNavForPath,
  isNavItemActive,
  isSectionExpanded,
  sectionStorageKey,
  sidebarNav,
  subsectionDomId,
  subsectionKeysForSection,
  subsectionStorageKey,
  toggleExpandedSubsection,
  type ExpandedSubsections,
  type SidebarNavItem,
} from "./sidebar-nav"

const ACCESS_KEY = subsectionStorageKey("enterprise-intelligence", "access-policies")
const CONFIG_AI_KEY = subsectionStorageKey("config", "ai")

const CHILD_ROUTES = [
  ["/wiki/policy?view=people", "People"],
  ["/wiki/policy?view=departments", "Departments"],
  ["/wiki/policy?view=scopes", "Teams & Projects"],
  ["/wiki/policy?view=governance", "Capabilities"],
  ["/wiki/policy?view=advanced", "Advanced Policies"],
  ["/wiki/policy?view=history", "History"],
] as const

const accessItems = sidebarNav.filter(
  (item) => item.section === "enterprise-intelligence" && item.subsection === "access-policies",
)

function urlParts(href: string): { pathname: string; searchParams: URLSearchParams } {
  const parsed = new URL(href, "http://localhost")
  return { pathname: parsed.pathname, searchParams: parsed.searchParams }
}

function freshLoad(href: string): ExpandedSubsections {
  const { pathname } = urlParts(href)
  return expandedNavForPath(pathname, buildInitialExpandedSubsections(), sidebarNav)
}

function activeChildren(href: string): string[] {
  const { pathname, searchParams } = urlParts(href)
  return accessItems
    .filter((item) => isNavItemActive(item.href, pathname, sidebarNav as SidebarNavItem[], searchParams))
    .map((item) => item.label)
}

describe("Access & Policies behaves as a canonical sidebar group", () => {
  it("REGISTRY: the section declares its subsections through the canonical lookup", () => {
    expect(subsectionKeysForSection("config")).toEqual(configSubsections)
    expect(subsectionKeysForSection("enterprise-intelligence")).toEqual(enterpriseIntelligenceSubsections)
  })

  it("REGRESSION: a direct load of Departments expands the group without visiting People first", () => {
    const expanded = freshLoad("/wiki/policy?view=departments")
    expect(isSectionExpanded(expanded, ACCESS_KEY)).toBe(true)
    expect(isSectionExpanded(expanded, sectionStorageKey("enterprise-intelligence"))).toBe(true)
  })

  it("REGRESSION: every child route expands the group on a fresh load", () => {
    for (const [href] of CHILD_ROUTES) {
      const expanded = freshLoad(href)
      expect(`${href}:${isSectionExpanded(expanded, ACCESS_KEY)}`).toBe(`${href}:true`)
    }
  })

  it("REGRESSION: on a direct child load every sibling is still rendered", () => {
    for (const [href] of CHILD_ROUTES) {
      const expanded = freshLoad(href)
      expect(isSectionExpanded(expanded, ACCESS_KEY)).toBe(true)
      expect(accessItems.map((item) => item.label)).toEqual([
        "People",
        "Departments",
        "Teams & Projects",
        "Capabilities",
        "Advanced Policies",
        "History",
      ])
    }
  })

  it("ACTIVE: exactly the expected child is active on every child route", () => {
    for (const [href, label] of CHILD_ROUTES) {
      expect(`${href}:${activeChildren(href).join(",")}`).toBe(`${href}:${label}`)
    }
  })

  it("ACTIVE: a bare /wiki/policy does not steal active state from a query child", () => {
    expect(activeChildren("/wiki/policy")).toEqual([])
  })

  it("ACTIVE: an unrelated Enterprise Intelligence route activates no child", () => {
    for (const href of ["/wiki", "/wiki/audit", "/wiki/graph", "/wiki/operations/runtime"]) {
      expect(`${href}:${activeChildren(href).join(",")}`).toBe(`${href}:`)
    }
  })

  it("LIFECYCLE: navigating child to child keeps the group expanded", () => {
    let expanded = freshLoad("/wiki/policy?view=departments")
    for (const [href] of CHILD_ROUTES) {
      expanded = expandedNavForPath(urlParts(href).pathname, expanded, sidebarNav)
      expect(`${href}:${isSectionExpanded(expanded, ACCESS_KEY)}`).toBe(`${href}:true`)
    }
  })

  it("LIFECYCLE: navigating away and back re-expands, exactly as a canonical group does", () => {
    const away = expandedNavForPath("/wiki/audit", freshLoad("/wiki/policy?view=history"), sidebarNav)
    const back = expandedNavForPath("/wiki/policy", away, sidebarNav)
    expect(isSectionExpanded(back, ACCESS_KEY)).toBe(true)

    const configAway = expandedNavForPath("/wiki/audit", freshLoad("/models"), sidebarNav)
    const configBack = expandedNavForPath("/models", configAway, sidebarNav)
    expect(isSectionExpanded(configBack, CONFIG_AI_KEY)).toBe(true)
  })

  it("LIFECYCLE: manual collapse and re-expand uses the same toggle contract as canonical groups", () => {
    const expanded = freshLoad("/wiki/policy?view=people")
    const collapsed = toggleExpandedSubsection(expanded, ACCESS_KEY)
    expect(isSectionExpanded(collapsed, ACCESS_KEY)).toBe(false)
    expect(isSectionExpanded(toggleExpandedSubsection(collapsed, ACCESS_KEY), ACCESS_KEY)).toBe(true)

    const configExpanded = freshLoad("/models")
    const configCollapsed = toggleExpandedSubsection(configExpanded, CONFIG_AI_KEY)
    expect(isSectionExpanded(configCollapsed, CONFIG_AI_KEY)).toBe(false)
  })

  it("PARITY: Access & Policies and a canonical Configuration group behave identically on fresh load", () => {
    const accessFresh = freshLoad("/wiki/policy?view=departments")
    const configFresh = freshLoad("/models")
    expect(isSectionExpanded(accessFresh, ACCESS_KEY)).toBe(isSectionExpanded(configFresh, CONFIG_AI_KEY))
    expect(isSectionExpanded(accessFresh, sectionStorageKey("enterprise-intelligence"))).toBe(
      isSectionExpanded(configFresh, sectionStorageKey("config")),
    )
  })

  it("COLLAPSED RAIL: the section flyout groups its children instead of listing them flat", () => {
    const subs = subsectionKeysForSection("enterprise-intelligence")
    expect(subs).not.toBeNull()
    expect(subs?.map((sub) => sub.label)).toContain("Access & Policies")

    const grouped = sidebarNav.filter(
      (item) => item.section === "enterprise-intelligence" && item.subsection === "access-policies",
    )
    expect(grouped.length).toBe(6)
  })

  it("ARIA: the group is driven by the same storage key the canonical groups use", () => {
    expect(ACCESS_KEY).toBe("enterprise-intelligence:access-policies")
    expect(CONFIG_AI_KEY).toBe("config:ai")
    expect(subsectionDomId(ACCESS_KEY)).toBe("sidebar-sub-enterprise-intelligence-access-policies")
    expect(subsectionDomId(CONFIG_AI_KEY)).toBe("sidebar-sub-config-ai")
  })

  it("RENDERER: every section with subsections goes through one shared path, none special-cased", () => {
    const source = readFileSync(join(import.meta.dir, "components/AppSidebar.svelte"), "utf8")
    expect(source).not.toContain('section.key === "config"')
    expect(source).not.toContain('section.key === "operations"')
    expect(source).not.toContain('section.key === "enterprise-intelligence"')
    expect(source).toContain("subsectionKeysForSection(section.key)")
  })

  it("NO REGRESSION: canonical Configuration and Operations groups still expand from their own routes", () => {
    expect(isSectionExpanded(freshLoad("/models"), CONFIG_AI_KEY)).toBe(true)
    expect(isSectionExpanded(freshLoad("/mcp-servers"), subsectionStorageKey("config", "integrations"))).toBe(true)
    expect(isSectionExpanded(freshLoad("/usage"), subsectionStorageKey("operations", "usage-fleet"))).toBe(true)
    expect(isSectionExpanded(freshLoad("/audit-trail"), subsectionStorageKey("operations", "observability"))).toBe(true)
  })
})
