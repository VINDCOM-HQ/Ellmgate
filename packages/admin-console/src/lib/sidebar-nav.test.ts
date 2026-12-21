import { License } from "@vindcom/platform-core/schemas/license"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { describe, expect, it } from "bun:test"
import {
  buildInitialExpandedSubsections,
  buildTopBarBreadcrumbs,
  canViewSidebarNavItem,
  commandPaletteSectionLabel,
  enterpriseFeatureAccessForHref,
  isNavItemLicensed,
  isSidebarSectionActive,
  visibleSidebarItemsForSection,
  expandedNavForPath,
  expandedSubsectionsForPath,
  isNavItemActive,
  isSectionExpanded,
  operationsSubsections,
  sectionStorageKey,
  sidebarNav,
  sidebarPrimarySections,
  subsectionStorageKey,
  toggleExpandedSection,
  toggleExpandedSubsection,
  visibleNavShortcuts,
} from "./sidebar-nav"

describe("sidebar-nav", () => {
  it("groups AI config items into the ai subsection", () => {
    const ai = sidebarNav.filter((item) => item.section === "config" && item.subsection === "ai")
    expect(ai.map((item) => item.label)).toEqual([
      "Models",
      "Personas",
      "Instructions",
      "AGENTS.md",
      "Language & Style",
      "Commands",
      "Skills",
    ])
  })

  it("groups operations items into subsections", () => {
    const usageFleet = sidebarNav.filter((item) => item.section === "operations" && item.subsection === "usage-fleet")
    expect(usageFleet.map((item) => item.label)).toEqual(["Usage & Limits", "Agents", "Gateway Ops"])
    expect(operationsSubsections.map((entry) => entry.key)).not.toContain("market-intelligence")
  })

  it("has no in-console documentation entry", () => {
    expect(sidebarNav.some((item) => item.href.startsWith("/documentation"))).toBe(false)
    expect(sidebarNav.some((item) => item.label === "Documentation")).toBe(false)
  })

  it("places device enrolment under system and has no downloads entry", () => {
    const enrollment = sidebarNav.find((item) => item.href === "/device-enrollment")
    expect(enrollment?.section).toBe("system")
    expect(enrollment?.label).toBe("Device enrolment")
    expect(sidebarNav.some((item) => item.href === "/downloads")).toBe(false)
  })

  it("keeps Encryption & keys in Settings under System, not in Risk & compliance", () => {
    const risk = sidebarNav.filter((item) => item.section === "operations" && item.subsection === "risk")
    expect(risk.map((item) => item.href)).toEqual(["/shadow-ai"])
    expect(sidebarNav.some((item) => item.href === "/encryption")).toBe(false)
    const settings = sidebarNav.find((item) => item.href === "/settings")
    expect(settings?.section).toBe("system")
    expect(settings?.keywords).toContain("encryption")
    expect(buildTopBarBreadcrumbs("/settings")).toEqual([{ label: "System" }, { label: "Settings", href: "/settings" }])
  })

  it("offers Encryption & keys as a command palette shortcut to the Settings section", () => {
    const shortcuts = visibleNavShortcuts({ view_configuration: true })
    expect(shortcuts.map(({ shortcut }) => [shortcut.label, shortcut.href])).toEqual([
      ["Encryption & keys", "/settings#encryption"],
    ])
    expect(shortcuts[0]?.parent.href).toBe("/settings")
    expect(commandPaletteSectionLabel(shortcuts[0]?.parent.section, shortcuts[0]?.parent.subsection)).toBe("System")
  })

  it("hides the Encryption & keys shortcut from people who cannot open Settings", () => {
    expect(visibleNavShortcuts({ manage_security: true, manage_devices: true })).toEqual([])
    expect(visibleNavShortcuts({})).toEqual([])
  })

  it("renames session navigation labels", () => {
    expect(sidebarNav.find((item) => item.href === "/sessions")?.label).toBe("Session Exports")
    expect(sidebarNav.find((item) => item.href === "/observability/sessions")?.label).toBe("Session Activity")
  })

  it("exposes the Wiki entry under enterprise-intelligence", () => {
    const wiki = sidebarNav.find((item) => item.href === "/wiki")
    expect(wiki?.section).toBe("enterprise-intelligence")
    expect(wiki?.section).not.toBe("operations")
    expect(wiki?.subsection).not.toBe("quality")
  })

  it("groups the enterprise-intelligence wiki routes into that section", () => {
    for (const href of ["/wiki/graph", "/wiki/review", "/wiki/audit", "/wiki/policy"]) {
      const item = sidebarNav.find((entry) => entry.href === href || (entry.href.split("?")[0] ?? entry.href) === href)
      expect(`${href}:${item !== undefined}`).toBe(`${href}:true`)
      expect(`${href}:${item?.section}`).toBe(`${href}:enterprise-intelligence`)
    }
  })

  it("keeps /wiki/settings entitlement-protected without making a redirect a navigation destination", () => {
    expect(License.enterpriseNavRouteFor("/wiki/settings")).not.toBeNull()
    expect(sidebarNav.some((entry) => entry.href.split("?")[0] === "/wiki/settings")).toBe(false)
  })

  it("marks wiki routes as needing their Enterprise feature when feature access is unavailable", () => {
    for (const href of ["/wiki", "/wiki/graph", "/wiki/review", "/wiki/audit", "/wiki/policy", "/wiki/settings"]) {
      const feature = License.enterpriseNavRouteFor(href)?.feature
      expect(feature).toBeDefined()
      if (feature === undefined) continue
      expect(enterpriseFeatureAccessForHref({ [feature]: "needs_enterprise" }, href)).toBe("needs_enterprise")
      expect(enterpriseFeatureAccessForHref({ [feature]: "available" }, href)).toBe("available")
    }
  })

  it("keeps the six primary sidebar sections", () => {
    expect(sidebarPrimarySections.map((entry) => entry.key)).toEqual([
      "overview",
      "identity",
      "config",
      "operations",
      "enterprise-intelligence",
      "system",
    ])
    expect(sidebarPrimarySections.at(-1)?.key).toBe("system")
  })

  it("defaults all subsections collapsed", () => {
    const expanded = buildInitialExpandedSubsections()
    expect(Object.keys(expanded)).toHaveLength(0)
    for (const sub of operationsSubsections) {
      expect(expanded[subsectionStorageKey("operations", sub.key)]).toBeUndefined()
    }
  })

  it("toggles subsection expansion immutably", () => {
    const key = subsectionStorageKey("operations", "risk")
    const collapsed = toggleExpandedSubsection(buildInitialExpandedSubsections(), key)
    expect(collapsed[key]).toBe(true)
    const expandedAgain = toggleExpandedSubsection(collapsed, key)
    expect(expandedAgain[key]).toBe(false)
  })

  it("auto-expands only the subsection for the active path", () => {
    const initial = buildInitialExpandedSubsections()
    const next = expandedSubsectionsForPath("/observability/alerts", initial)
    expect(next[subsectionStorageKey("operations", "observability")]).toBe(true)
    const collapsedRisk = toggleExpandedSubsection(next, subsectionStorageKey("operations", "risk"))
    const unchanged = expandedSubsectionsForPath("/observability/alerts", collapsedRisk)
    expect(unchanged[subsectionStorageKey("operations", "risk")]).toBe(true)
  })

  it("formats command palette section labels", () => {
    expect(commandPaletteSectionLabel("operations", "observability")).toBe("Operations · Observability")
    expect(commandPaletteSectionLabel("config", "ai")).toBe("Configuration · AI")
    expect(commandPaletteSectionLabel("system", undefined)).toBe("System")
  })

  it("defaults top-level sections collapsed", () => {
    const expanded = buildInitialExpandedSubsections()
    expect(isSectionExpanded(expanded, sectionStorageKey("identity"))).toBe(false)
    expect(isSectionExpanded(expanded, sectionStorageKey("config"))).toBe(false)
  })

  it("toggles top-level section expansion immutably", () => {
    const key = sectionStorageKey("identity")
    const expanded = toggleExpandedSection(buildInitialExpandedSubsections(), key)
    expect(isSectionExpanded(expanded, key)).toBe(true)
    const collapsedAgain = toggleExpandedSection(expanded, key)
    expect(isSectionExpanded(collapsedAgain, key)).toBe(false)
  })

  it("auto-expands the active top-level section and subsection", () => {
    const identityKey = sectionStorageKey("identity")
    const next = expandedNavForPath("/users", buildInitialExpandedSubsections())
    expect(isSectionExpanded(next, identityKey)).toBe(true)

    const observability = expandedNavForPath("/observability/alerts", buildInitialExpandedSubsections())
    expect(observability[subsectionStorageKey("operations", "observability")]).toBe(true)
    expect(isSectionExpanded(observability, sectionStorageKey("operations"))).toBe(true)
  })

  it("builds top bar breadcrumbs from sidebar section and page labels", () => {
    expect(buildTopBarBreadcrumbs("/")).toEqual([{ label: "Dashboard" }])
    expect(buildTopBarBreadcrumbs("/departments")).toEqual([
      { label: "Identity & Access" },
      { label: "Departments", href: "/departments" },
    ])
    expect(buildTopBarBreadcrumbs("/integration-access-keys")).toEqual([
      { label: "Configuration" },
      { label: "Integrations" },
      { label: "Integration Keys", href: "/integration-access-keys" },
    ])
    expect(buildTopBarBreadcrumbs("/observability/sessions")).toEqual([
      { label: "Operations" },
      { label: "Session Activity", href: "/observability/sessions" },
    ])
    expect(buildTopBarBreadcrumbs("/evals/runs/run-1")).toEqual([
      { label: "Operations" },
      { label: "Evaluations", href: "/evals" },
      { label: "runs / run-1" },
    ])
    expect(buildTopBarBreadcrumbs("/observability/traces/trace-abc")).toEqual([
      { label: "Operations" },
      { label: "Session Activity", href: "/observability/sessions" },
      { label: "Trace trace-abc" },
    ])
    expect(buildTopBarBreadcrumbs("/observability/logs")).toEqual([
      { label: "Operations" },
      { label: "Service Logs", href: "/observability/logs" },
    ])
  })

  it("returns visible items for a sidebar section", () => {
    const identity = visibleSidebarItemsForSection("identity", { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(identity.map((item) => item.label)).toEqual(["Users", "Departments", "Roles", "IdP"])
  })

  it("detects active sidebar sections from the current path", () => {
    expect(isSidebarSectionActive("identity", "/users", { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toBe(true)
    expect(isSidebarSectionActive("config", "/users", { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toBe(false)
  })

  it("filters sidebar items by permission flags", () => {
    const logsItem = sidebarNav.find((item) => item.href === "/observability/logs")
    expect(logsItem).toBeDefined()
    expect(canViewSidebarNavItem(logsItem!, {})).toBe(false)
    expect(canViewSidebarNavItem(logsItem!, { view_operational_logs: true })).toBe(true)
    expect(canViewSidebarNavItem(logsItem!, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toBe(true)
  })

  it("gates Gateway Ops on usage-view any-of permissions matching page load", () => {
    const gatewayOps = sidebarNav.find((item) => item.href === "/gateway-ops")
    expect(gatewayOps).toBeDefined()
    expect(gatewayOps!.anyOfPermissions).toEqual(["view_all_usage", "manage_departments"])
    expect(canViewSidebarNavItem(gatewayOps!, {})).toBe(false)
    expect(canViewSidebarNavItem(gatewayOps!, { view_all_usage: true })).toBe(true)
    expect(canViewSidebarNavItem(gatewayOps!, { view_department_usage: true })).toBe(false)
    expect(canViewSidebarNavItem(gatewayOps!, { manage_departments: true })).toBe(true)
    expect(canViewSidebarNavItem(gatewayOps!, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toBe(true)
    expect(canViewSidebarNavItem(gatewayOps!, { use_agent: true })).toBe(false)
  })

  it("activates only the most specific nav item", () => {
    expect(isNavItemActive("/observability/sessions", "/observability/sessions", sidebarNav)).toBe(true)
    expect(isNavItemActive("/observability/sessions", "/observability/logs", sidebarNav)).toBe(false)
  })
})

describe("sidebar access gating for sensitive operations pages", () => {
  const item = (href: string) => {
    const found = sidebarNav.find((entry) => entry.href === href)
    if (!found) throw new Error(`missing nav item ${href}`)
    return found
  }

  it("hides the audit trail, agents, users and roles from a plain member", () => {
    for (const href of ["/audit-log", "/audit-trail", "/agents", "/users", "/roles"]) {
      expect(canViewSidebarNavItem(item(href), { use_agent: true })).toBe(false)
      expect(canViewSidebarNavItem(item(href), { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toBe(true)
    }
  })

  it("lists the Community audit log with no licence lock, beside the Enterprise audit trail", () => {
    expect(item("/audit-log")).toMatchObject({ label: "Audit Log", section: "operations", subsection: "observability" })
    expect(License.ENTERPRISE_NAV_ROUTES.some((route) => route.href === "/audit-log")).toBe(false)
    expect(License.ENTERPRISE_NAV_ROUTES).toContainEqual({ href: "/audit-trail", feature: "auditTrail" })
  })

  it("shows each page to the matching view permission", () => {
    expect(canViewSidebarNavItem(item("/audit-trail"), { view_audit_trail: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/audit-log"), { view_audit_trail: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/agents"), { view_fleet: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/agents"), { view_all_usage: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/users"), { manage_departments: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/roles"), { manage_policies: true })).toBe(true)
  })

  it("shows Usage & Limits to usage viewers and chargeback exporters only", () => {
    expect(canViewSidebarNavItem(item("/usage"), { export_chargeback: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/usage"), { view_department_usage: true })).toBe(true)
    expect(canViewSidebarNavItem(item("/usage"), { use_agent: true })).toBe(false)
  })
})

describe("licence-hidden navigation items", () => {
  const connections = sidebarNav.find((item) => item.href === "/account/connections")

  it("Connected Accounts is hidden on Community and shown with the bot hosts licence", () => {
    if (!connections) throw new Error("nav item missing")
    expect(isNavItemLicensed(connections, {})).toBe(false)
    expect(isNavItemLicensed(connections, { botHosts: "needs_enterprise" })).toBe(false)
    expect(isNavItemLicensed(connections, { botHosts: "available" })).toBe(true)
  })

  it("items without a licence condition are always shown", () => {
    const models = sidebarNav.find((item) => item.href === "/models")
    if (!models) throw new Error("nav item missing")
    expect(isNavItemLicensed(models, {})).toBe(true)
  })
})
