import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  buildInitialExpandedSubsections,
  canViewSidebarNavItem,
  enterpriseIntelligenceSubsections,
  expandedNavForPath,
  isNavItemActive,
  sectionStorageKey,
  sidebarNav,
  subsectionKeysForSection,
  subsectionStorageKey,
  toggleExpandedSubsection,
  type SidebarNavItem,
} from "./sidebar-nav"

const here = (import.meta as ImportMeta & { dir: string }).dir
const sidebarComponent = readFileSync(join(here, "components/AppSidebar.svelte"), "utf8")

const SECTION = "enterprise-intelligence"
const eiItems = sidebarNav.filter((item) => item.section === SECTION)
const groupKey = (sub: string) => subsectionStorageKey(SECTION, sub)

function groupOrderAsRendered(): string[] {
  const seen: string[] = []
  for (const item of eiItems) {
    if (!item.subsection) continue
    if (!seen.includes(item.subsection)) seen.push(item.subsection)
  }
  return seen
}

describe("Enterprise Intelligence navigation is grouped by what the operator is doing", () => {
  it("declares exactly the four working groups, in operator order", () => {
    expect(enterpriseIntelligenceSubsections.map((sub) => sub.key)).toEqual([
      "knowledge",
      "governance",
      "access-policies",
      "ei-operations",
    ])
    expect(enterpriseIntelligenceSubsections.map((sub) => sub.label)).toEqual([
      "Knowledge",
      "Governance",
      "Access & Policies",
      "Operations",
    ])
  })

  it("renders the groups in declared order, independent of which items happen to be visible", () => {
    expect(sidebarComponent).toContain("{@render subsectionGroup(section.key, subsections)}")
    for (const positional of ["rendered.has(", "rendered.add(", "new Set<string>()"]) {
      expect(`${positional}:${sidebarComponent.includes(positional)}`).toBe(`${positional}:false`)
    }
  })

  it("keeps the declaration order and the nav item order in agreement, so the file reads as it renders", () => {
    expect(groupOrderAsRendered()).toEqual(enterpriseIntelligenceSubsections.map((sub) => sub.key))
  })

  it("keeps a group reachable when the operator cannot see its first declared item", () => {
    const readerOnly = { admin: false }
    const governanceVisible = eiItems.filter(
      (item) => item.subsection === "governance" && canViewSidebarNavItem(item, readerOnly),
    )
    expect(governanceVisible.map((item) => item.href)).toEqual(["/wiki/activity"])
    const firstDeclared = eiItems.find((item) => item.subsection === "governance")
    expect(firstDeclared?.href).toBe("/wiki/review")
    expect(canViewSidebarNavItem(firstDeclared as SidebarNavItem, readerOnly)).toBe(false)
  })

  it("keeps Overview outside every group, so the section entry point is never hidden behind a collapse", () => {
    const overview = eiItems.find((item) => item.href === "/wiki/overview")
    expect(overview?.subsection).toBeUndefined()
    expect(eiItems[0]?.href).toBe("/wiki/overview")
  })

  it("assigns every other Enterprise Intelligence destination to a declared group", () => {
    const declared = new Set(enterpriseIntelligenceSubsections.map((sub) => sub.key))
    const ungrouped = eiItems.filter((item) => item.href !== "/wiki/overview" && !item.subsection)
    expect(ungrouped.map((item) => item.href)).toEqual([])
    for (const item of eiItems) {
      if (!item.subsection) continue
      expect(`${item.href}:${declared.has(item.subsection)}`).toBe(`${item.href}:true`)
    }
  })

  it("puts each destination in the group that matches its purpose", () => {
    const membership: Record<string, string> = Object.fromEntries(
      eiItems.filter((item) => item.subsection).map((item) => [item.href, item.subsection as string]),
    )
    expect(membership["/wiki"]).toBe("knowledge")
    expect(membership["/wiki/graph"]).toBe("knowledge")
    expect(membership["/wiki/source-compiler"]).toBe("knowledge")
    expect(membership["/wiki/review"]).toBe("governance")
    expect(membership["/wiki/audit"]).toBe("governance")
    expect(membership["/wiki/activity"]).toBe("governance")
    expect(membership["/wiki/policy?view=people"]).toBe("access-policies")
    expect(membership["/wiki/policy?view=advanced"]).toBe("access-policies")
    expect(membership["/wiki/operations/runtime"]).toBe("ei-operations")
    expect(membership["/wiki/operations/retrieval"]).toBe("ei-operations")
    expect(membership["/wiki/operations/librarian"]).toBe("ei-operations")
    expect(membership["/wiki/operations/sessions"]).toBe("ei-operations")
  })

  it("reuses the canonical subsection registry rather than a second grouping mechanism", () => {
    expect(subsectionKeysForSection(SECTION)).toBe(enterpriseIntelligenceSubsections)
    expect(subsectionKeysForSection("config")).not.toBeNull()
    expect(subsectionKeysForSection("operations")).not.toBeNull()
  })

  it("keeps ungrouped items reachable in the collapsed rail flyout, not only in the expanded nav", () => {
    const flyout = sidebarComponent.slice(
      sidebarComponent.indexOf("{#snippet collapsedSectionFlyout"),
      sidebarComponent.indexOf("{#snippet navLink"),
    )
    expect(flyout).toContain("const ungrouped = visibleSectionItems(sectionKey).filter(")
    expect(flyout).toContain("!item.subsection || !subKeys.has(item.subsection)")
    const groupedOnly = flyout.indexOf("visibleSubsectionItems(sectionKey, sub.key)")
    expect(flyout.indexOf("const ungrouped")).toBeLessThan(groupedOnly)
  })

  it("adds no competing navigation layer to the sidebar component", () => {
    const groupHeaderRenders = sidebarComponent.match(/\{@render subsectionGroup\(/g) ?? []
    expect(groupHeaderRenders.length).toBe(1)
    expect(sidebarComponent).not.toContain("enterpriseIntelligenceSubsections")
  })
})

describe("grouping does not regress the sidebar lifecycle proven for Access & Policies", () => {
  const deepLinks: ReadonlyArray<readonly [string, string]> = [
    ["/wiki", "knowledge"],
    ["/wiki/graph", "knowledge"],
    ["/wiki/source-compiler", "knowledge"],
    ["/wiki/review", "governance"],
    ["/wiki/audit", "governance"],
    ["/wiki/activity", "governance"],
    ["/wiki/policy", "access-policies"],
    ["/wiki/operations/runtime", "ei-operations"],
    ["/wiki/operations/retrieval", "ei-operations"],
    ["/wiki/operations/librarian", "ei-operations"],
    ["/wiki/operations/sessions", "ei-operations"],
  ]

  it("expands the owning group and the section on a cold deep link", () => {
    for (const [path, sub] of deepLinks) {
      const expanded = expandedNavForPath(path, buildInitialExpandedSubsections())
      expect(`${path}:group`).toBe(expanded[groupKey(sub)] === true ? `${path}:group` : `${path}:collapsed`)
      expect(`${path}:section`).toBe(
        expanded[sectionStorageKey(SECTION)] === true ? `${path}:section` : `${path}:section-collapsed`,
      )
    }
  })

  it("expands only the owning group, never every group under /wiki", () => {
    for (const [path, sub] of deepLinks) {
      const expanded = expandedNavForPath(path, buildInitialExpandedSubsections())
      const opened = enterpriseIntelligenceSubsections
        .map((candidate) => candidate.key)
        .filter((candidate) => expanded[groupKey(candidate)] === true)
      expect(`${path}:${opened.join(",")}`).toBe(`${path}:${sub}`)
    }
  })

  it("survives a refresh: re-running expansion on a persisted state is stable", () => {
    const first = expandedNavForPath("/wiki/operations/librarian", buildInitialExpandedSubsections())
    const second = expandedNavForPath("/wiki/operations/librarian", first)
    expect(second).toBe(first)
  })

  it("keeps a group the operator opened by hand open when they deep link elsewhere", () => {
    const manuallyOpened = toggleExpandedSubsection(buildInitialExpandedSubsections(), groupKey("governance"))
    const expanded = expandedNavForPath("/wiki/graph", manuallyOpened)
    expect(expanded[groupKey("governance")]).toBe(true)
    expect(expanded[groupKey("knowledge")]).toBe(true)
  })

  it("lets an operator collapse and re-expand a group without expansion forcing it back open", () => {
    const opened = expandedNavForPath("/wiki/graph", buildInitialExpandedSubsections())
    const collapsed = toggleExpandedSubsection(opened, groupKey("knowledge"))
    expect(collapsed[groupKey("knowledge")]).toBe(false)
    expect(toggleExpandedSubsection(collapsed, groupKey("knowledge"))[groupKey("knowledge")]).toBe(true)
  })

  it("keeps siblings visible inside the open group", () => {
    const knowledge = eiItems.filter((item) => item.subsection === "knowledge").map((item) => item.href)
    expect(knowledge).toEqual(["/wiki", "/wiki/graph", "/wiki/source-compiler"])
    const operations = eiItems.filter((item) => item.subsection === "ei-operations").map((item) => item.href)
    expect(operations).toEqual([
      "/wiki/operations/runtime",
      "/wiki/operations/retrieval",
      "/wiki/operations/librarian",
      "/wiki/operations/sessions",
    ])
  })

  it("marks exactly one child active, and never marks Wiki active for a sibling route", () => {
    const activeFor = (path: string, params?: URLSearchParams): string[] =>
      eiItems.filter((item) => isNavItemActive(item.href, path, sidebarNav, params)).map((item) => item.href)
    expect(activeFor("/wiki")).toEqual(["/wiki"])
    expect(activeFor("/wiki/audit")).toEqual(["/wiki/audit"])
    expect(activeFor("/wiki/operations/librarian")).toEqual(["/wiki/operations/librarian"])
    expect(activeFor("/wiki/policy", new URLSearchParams("view=advanced"))).toEqual(["/wiki/policy?view=advanced"])
  })

  it("still expands Access & Policies for every one of its query-addressed children", () => {
    for (const view of ["people", "departments", "scopes", "governance", "advanced", "history"]) {
      const expanded = expandedNavForPath("/wiki/policy", buildInitialExpandedSubsections())
      expect(`${view}:${expanded[groupKey("access-policies")] === true}`).toBe(`${view}:true`)
    }
  })

  it("gives each group a stable storage key and an ARIA-addressable id", () => {
    for (const sub of enterpriseIntelligenceSubsections) {
      expect(groupKey(sub.key)).toBe(`${SECTION}:${sub.key}`)
    }
    expect(sidebarComponent).toContain("aria-expanded={expanded}")
    expect(sidebarComponent).toContain("aria-controls={domId}")
    expect(sidebarComponent).toContain('role="group"')
  })

  it("leaves other sections' grouping untouched", () => {
    const custom: SidebarNavItem[] = [
      { href: "/models", label: "Models", icon: "cpu", section: "config", subsection: "ai" },
    ]
    const expanded = expandedNavForPath("/models", buildInitialExpandedSubsections(), custom)
    expect(expanded[subsectionStorageKey("config", "ai")]).toBe(true)
  })
})
