import type { LicenseAccessContext, FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
import { isFeatureRouteLocked, findNavRouteFeature } from "@vindcom/platform-core/schemas/license-access"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  AUDIT_TRAIL_VIEW_PERMISSIONS,
  FLEET_VIEW_PERMISSIONS,
  ROLE_DIRECTORY_PERMISSIONS,
  USAGE_VIEW_PERMISSIONS,
  USER_DIRECTORY_PERMISSIONS,
  configurationReaders,
} from "./access-permissions"

const AI_READERS = configurationReaders("ai")
const SECURITY_READERS = configurationReaders("security")
const PLATFORM_READERS = configurationReaders("platform")
const DEVICE_READERS = configurationReaders("devices")
const DEPARTMENT_READERS = ["manage_departments", "view_all_usage", "view_department_usage"] as const

export interface SidebarNavItem {
  href: string
  label: string
  icon: string
  section?: string
  subsection?: string
  permission?: string
  anyOfPermissions?: readonly string[]
  hideUnlessLicensed?: License.FeatureFlagKey
  keywords?: readonly string[]
}

export interface SidebarNavShortcut {
  href: string
  label: string
  icon: string
  parentHref: string
  keywords: readonly string[]
}

export function isNavItemLicensed(
  item: SidebarNavItem,
  featureAccess: Partial<Record<License.FeatureFlagKey, FeatureAccess>>,
): boolean {
  return item.hideUnlessLicensed === undefined || featureAccess[item.hideUnlessLicensed] === "available"
}

export const configSubsections = [
  { key: "ai", label: "AI" },
  { key: "integrations", label: "Integrations" },
  { key: "security", label: "Security" },
  { key: "customization", label: "Customization" },
] as const

export const enterpriseIntelligenceSubsections = [
  { key: "knowledge", label: "Knowledge" },
  { key: "governance", label: "Governance" },
  { key: "access-policies", label: "Access & Policies" },
  { key: "ei-operations", label: "Operations" },
] as const

export const operationsSubsections = [
  { key: "usage-fleet", label: "Usage & fleet" },
  { key: "observability", label: "Observability" },
  { key: "quality", label: "Quality" },
  { key: "risk", label: "Risk & compliance" },
] as const

export const sectionSubsections: Readonly<Record<string, readonly { key: string; label: string }[]>> = {
  config: configSubsections,
  operations: operationsSubsections,
  "enterprise-intelligence": enterpriseIntelligenceSubsections,
}

export const sidebarPrimarySections = [
  { key: "overview", label: null, icon: null },
  { key: "identity", label: "Identity & Access", icon: "user-cog" },
  { key: "config", label: "Configuration", icon: "sliders-horizontal" },
  { key: "operations", label: "Operations", icon: "gauge" },
  { key: "enterprise-intelligence", label: "Enterprise Intelligence", icon: "brain-circuit" },
  { key: "system", label: "System", icon: "server" },
] as const

export const sidebarSections = sidebarPrimarySections

export type ExpandedSubsections = Record<string, boolean>

export function buildInitialExpandedSubsections(): ExpandedSubsections {
  return {}
}

export function toggleExpandedSubsection(expanded: ExpandedSubsections, key: string): ExpandedSubsections {
  return { ...expanded, [key]: !expanded[key] }
}

export function isPathActive(href: string, path: string): boolean {
  if (href === "/") return path === "/"
  const { pathname } = splitNavHref(href)
  return path === pathname || path.startsWith(`${pathname}/`)
}

function splitNavHref(href: string): { pathname: string; searchParams: URLSearchParams } {
  const parsed = new URL(href, "http://localhost")
  return { pathname: parsed.pathname, searchParams: parsed.searchParams }
}

function navHrefQueryMatches(hrefParams: URLSearchParams, current: Pick<URLSearchParams, "get">): boolean {
  for (const [key, value] of hrefParams.entries()) {
    if (current.get(key) !== value) {
      return false
    }
  }
  return true
}

export function isNavItemActive(
  href: string,
  path: string,
  nav: SidebarNavItem[],
  currentSearchParams?: Pick<URLSearchParams, "get">,
): boolean {
  const { pathname: hrefPath, searchParams: hrefParams } = splitNavHref(href)
  const searchParams = currentSearchParams ?? new URLSearchParams()

  if (path !== hrefPath) {
    if (hrefPath === "/" && path === "/") return true
    if (!path.startsWith(`${hrefPath}/`)) return false
    if (hrefParams.toString()) return false
    const moreSpecific = nav.some((item) => {
      const other = splitNavHref(item.href)
      return (
        item.href !== href &&
        other.pathname.startsWith(`${hrefPath}/`) &&
        (path === other.pathname || path.startsWith(`${other.pathname}/`))
      )
    })
    return !moreSpecific
  }

  if (hrefParams.toString()) {
    return navHrefQueryMatches(hrefParams, searchParams)
  }

  const moreSpecificQueryMatch = nav.some((item) => {
    if (item.href === href) return false
    const other = splitNavHref(item.href)
    if (other.pathname !== hrefPath) return false
    if (!other.searchParams.toString()) return false
    return navHrefQueryMatches(other.searchParams, searchParams)
  })
  return !moreSpecificQueryMatch
}

export function canViewSidebarNavItem(item: SidebarNavItem, permissionFlags: Record<string, boolean>): boolean {
  const anyOf = item.anyOfPermissions ?? []
  if (!item.permission && anyOf.length === 0) return true
  if (anyOf.length > 0 && anyOf.some((permission) => permissionFlags[permission] === true)) return true
  if (item.permission && permissionFlags[item.permission] === true) return true
  return false
}

export function visibleSidebarItemsForSection(
  sectionKey: string,
  permissionFlags: Record<string, boolean>,
): SidebarNavItem[] {
  return sidebarNav.filter((item) => {
    if (item.section !== sectionKey) return false
    if (!canViewSidebarNavItem(item, permissionFlags)) return false
    return true
  })
}

export function isSidebarSectionActive(
  sectionKey: string,
  path: string,
  permissionFlags: Record<string, boolean>,
): boolean {
  return visibleSidebarItemsForSection(sectionKey, permissionFlags).some((item) =>
    isNavItemActive(item.href, path, sidebarNav),
  )
}

export function subsectionKeysForSection(sectionKey: string): readonly { key: string; label: string }[] | null {
  return sectionSubsections[sectionKey] ?? null
}

function pathnameMatchesNavItem(
  itemHref: string,
  path: string,
  navItems: readonly SidebarNavItem[] = sidebarNav,
): boolean {
  const { pathname } = splitNavHref(itemHref)
  if (path === pathname) return true
  if (!path.startsWith(`${pathname}/`)) return false
  return !navItems.some((other) => {
    const otherPathname = splitNavHref(other.href).pathname
    return (
      otherPathname !== pathname &&
      otherPathname.startsWith(`${pathname}/`) &&
      (path === otherPathname || path.startsWith(`${otherPathname}/`))
    )
  })
}

export function expandedSubsectionsForPath(
  path: string,
  expanded: ExpandedSubsections,
  navItems: readonly SidebarNavItem[] = sidebarNav,
): ExpandedSubsections {
  let changed = false
  const next: ExpandedSubsections = { ...expanded }

  for (const [section, subs] of Object.entries(sectionSubsections)) {
    for (const sub of subs) {
      const key = subsectionStorageKey(section, sub.key)
      const items = navItems.filter((item) => item.section === section && item.subsection === sub.key)
      if (items.some((item) => pathnameMatchesNavItem(item.href, path, navItems)) && !next[key]) {
        next[key] = true
        changed = true
      }
    }
  }

  return changed ? next : expanded
}

export function subsectionDomId(storageKey: string): string {
  return `sidebar-sub-${storageKey.replaceAll(":", "-")}`
}

export const sidebarNav: SidebarNavItem[] = [
  { href: "/", label: "Dashboard", icon: "grid", section: "overview" },
  {
    href: "/users",
    label: "Users",
    icon: "users",
    section: "identity",
    anyOfPermissions: USER_DIRECTORY_PERMISSIONS,
  },
  {
    href: "/departments",
    label: "Departments",
    icon: "building",
    section: "identity",
    anyOfPermissions: DEPARTMENT_READERS,
  },
  { href: "/roles", label: "Roles", icon: "shield", section: "identity", anyOfPermissions: ROLE_DIRECTORY_PERMISSIONS },
  { href: "/identity-provider", label: "IdP", icon: "key", section: "identity", anyOfPermissions: PLATFORM_READERS },
  { href: "/models", label: "Models", icon: "cpu", section: "config", subsection: "ai", anyOfPermissions: AI_READERS },
  {
    href: "/personas",
    label: "Personas",
    icon: "wand",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/config-lists",
    label: "Instructions",
    icon: "list",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/agents-md",
    label: "AGENTS.md",
    icon: "file-text",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/language-style",
    label: "Language & Style",
    icon: "languages",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/commands",
    label: "Commands",
    icon: "terminal",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/skills",
    label: "Skills",
    icon: "book-open",
    section: "config",
    subsection: "ai",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/mcp-servers",
    label: "MCP Servers",
    icon: "plug",
    section: "config",
    subsection: "integrations",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/integration-access-keys",
    label: "Integration Keys",
    icon: "key",
    section: "config",
    subsection: "integrations",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/declarative-plugins",
    label: "Plugins",
    icon: "puzzle",
    section: "config",
    subsection: "integrations",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/web-search",
    label: "Web Search",
    icon: "globe",
    section: "config",
    subsection: "integrations",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/bot-hosts",
    label: "Bot Hosts",
    icon: "bot",
    section: "config",
    subsection: "integrations",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/account/connections",
    label: "Connected Accounts",
    icon: "plug",
    section: "config",
    subsection: "customization",
    hideUnlessLicensed: "botHosts",
  },
  {
    href: "/security",
    label: "Security",
    icon: "shield-alert",
    section: "config",
    subsection: "security",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/policies",
    label: "Policies",
    icon: "file-check",
    section: "config",
    subsection: "security",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/sandbox-policies",
    label: "Sandbox Policies",
    icon: "shield-alert",
    section: "config",
    subsection: "security",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/elevated-execution",
    label: "Elevated execution",
    icon: "shield-alert",
    section: "config",
    subsection: "security",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/advisor",
    label: "Advisor",
    icon: "eye",
    section: "config",
    subsection: "security",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/memory",
    label: "Context and sessions",
    icon: "brain",
    section: "config",
    subsection: "customization",
    anyOfPermissions: AI_READERS,
  },
  {
    href: "/usage",
    label: "Usage & Limits",
    icon: "bar-chart",
    section: "operations",
    subsection: "usage-fleet",
    anyOfPermissions: [...USAGE_VIEW_PERMISSIONS, "export_chargeback", "manage_usage"],
  },
  {
    href: "/agents",
    label: "Agents",
    icon: "monitor",
    section: "operations",
    subsection: "usage-fleet",
    anyOfPermissions: FLEET_VIEW_PERMISSIONS,
  },
  {
    href: "/gateway-ops",
    label: "Gateway Ops",
    icon: "activity",
    section: "operations",
    subsection: "usage-fleet",
    anyOfPermissions: ["view_all_usage", "manage_departments"],
  },
  {
    href: "/observability/sessions",
    label: "Session Activity",
    icon: "activity",
    section: "operations",
    subsection: "observability",
    anyOfPermissions: ["view_observability_dashboards", "view_all_usage", "view_department_usage"],
  },
  {
    href: "/observability/explore",
    label: "Explore",
    icon: "search",
    section: "operations",
    subsection: "observability",
    permission: "view_observability_dashboards",
  },
  {
    href: "/audit-log",
    label: "Audit Log",
    icon: "scroll",
    section: "operations",
    subsection: "observability",
    anyOfPermissions: AUDIT_TRAIL_VIEW_PERMISSIONS,
  },
  {
    href: "/audit-trail",
    label: "Audit Trail",
    icon: "clipboard-list",
    section: "operations",
    subsection: "observability",
    anyOfPermissions: AUDIT_TRAIL_VIEW_PERMISSIONS,
  },
  {
    href: "/observability/logs",
    label: "Service Logs",
    icon: "scroll",
    section: "operations",
    subsection: "observability",
    permission: "view_operational_logs",
  },
  {
    href: "/observability/alerts",
    label: "Alerts",
    icon: "bell",
    section: "operations",
    subsection: "observability",
    permission: "view_observability_dashboards",
  },
  { href: "/wiki/overview", label: "Overview", icon: "gauge", section: "enterprise-intelligence" },
  { href: "/wiki", label: "Wiki", icon: "book-open", section: "enterprise-intelligence", subsection: "knowledge" },
  {
    href: "/wiki/graph",
    label: "Knowledge Graph",
    icon: "git-branch",
    section: "enterprise-intelligence",
    subsection: "knowledge",
  },
  {
    href: "/wiki/source-compiler",
    label: "Source Compiler",
    icon: "inbox",
    section: "enterprise-intelligence",
    subsection: "knowledge",
  },
  {
    href: "/wiki/review",
    label: "Review Queue",
    icon: "clipboard-list",
    section: "enterprise-intelligence",
    subsection: "governance",
    permission: "manage_knowledge",
  },
  {
    href: "/wiki/audit",
    label: "Audit",
    icon: "scroll-text",
    section: "enterprise-intelligence",
    subsection: "governance",
    permission: "manage_knowledge",
  },
  {
    href: "/wiki/activity",
    label: "Activity",
    icon: "activity",
    section: "enterprise-intelligence",
    subsection: "governance",
  },
  {
    href: "/wiki/policy?view=people",
    label: "People",
    icon: "user-cog",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/policy?view=departments",
    label: "Departments",
    icon: "building",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/policy?view=scopes",
    label: "Teams & Projects",
    icon: "users",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/policy?view=governance",
    label: "Capabilities",
    icon: "shield-check",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/policy?view=advanced",
    label: "Advanced Policies",
    icon: "sliders-horizontal",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/policy?view=history",
    label: "History",
    icon: "history",
    section: "enterprise-intelligence",
    subsection: "access-policies",
  },
  {
    href: "/wiki/operations/runtime",
    label: "Runtime",
    icon: "hive-config",
    section: "enterprise-intelligence",
    subsection: "ei-operations",
  },
  {
    href: "/wiki/operations/retrieval",
    label: "Retrieval & Embeddings",
    icon: "sliders-horizontal",
    section: "enterprise-intelligence",
    subsection: "ei-operations",
  },
  {
    href: "/wiki/operations/librarian",
    label: "Librarian",
    icon: "book-open",
    section: "enterprise-intelligence",
    subsection: "ei-operations",
  },
  {
    href: "/wiki/operations/sessions",
    label: "Sessions",
    icon: "history",
    section: "enterprise-intelligence",
    subsection: "ei-operations",
  },
  {
    href: "/evals",
    label: "Evaluations",
    icon: "target",
    section: "operations",
    subsection: "quality",
    anyOfPermissions: AI_READERS,
  },
  { href: "/sessions", label: "Session Exports", icon: "share", section: "operations", subsection: "quality" },
  {
    href: "/shadow-ai",
    label: "Shadow AI",
    icon: "scan-search",
    section: "operations",
    subsection: "risk",
    anyOfPermissions: SECURITY_READERS,
  },
  {
    href: "/device-enrollment",
    label: "Device enrolment",
    icon: "ticket",
    section: "system",
    anyOfPermissions: DEVICE_READERS,
  },
  {
    href: "/console-assistant",
    label: "Console Assistant",
    icon: "bot",
    section: "system",
    anyOfPermissions: PLATFORM_READERS,
  },
  {
    href: "/config-packs",
    label: "Config Packs",
    icon: "package-open",
    section: "system",
    anyOfPermissions: PLATFORM_READERS,
  },
  { href: "/releases", label: "Releases", icon: "package-open", section: "system", permission: "manage_platform" },
  { href: "/license", label: "License", icon: "key", section: "system", anyOfPermissions: PLATFORM_READERS },
  {
    href: "/settings",
    label: "Settings",
    icon: "settings",
    section: "system",
    anyOfPermissions: PLATFORM_READERS,
    keywords: [
      "tenant",
      "session timeouts",
      "PCI",
      "encryption",
      "keys",
      "config signing",
      "enrolled devices",
      "network proxy",
      "email",
      "logging",
    ],
  },
]

export const sidebarNavShortcuts: readonly SidebarNavShortcut[] = [
  {
    href: "/settings#encryption",
    label: "Encryption & keys",
    icon: "key",
    parentHref: "/settings",
    keywords: ["data key", "key rotation", "key provider", "recovery key"],
  },
]

export function visibleNavShortcuts(
  permissionFlags: Record<string, boolean>,
): { readonly shortcut: SidebarNavShortcut; readonly parent: SidebarNavItem }[] {
  return sidebarNavShortcuts.flatMap((shortcut) => {
    const parent = sidebarNav.find((item) => item.href === shortcut.parentHref)
    return parent && canViewSidebarNavItem(parent, permissionFlags) ? [{ shortcut, parent }] : []
  })
}

export const gettingStartedNavItem = {
  href: "/getting-started",
  label: "Getting Started",
  icon: "rocket",
} as const

export function subsectionStorageKey(section: string, subsection: string): string {
  return `${section}:${subsection}`
}

export function sectionStorageKey(sectionKey: string): string {
  return `section:${sectionKey}`
}

export function sectionDomId(sectionKey: string): string {
  return `sidebar-section-${sectionKey}`
}

export function isSectionExpanded(expanded: ExpandedSubsections, key: string): boolean {
  return expanded[key] === true
}

export function toggleExpandedSection(expanded: ExpandedSubsections, key: string): ExpandedSubsections {
  return toggleExpandedSubsection(expanded, key)
}

export function sectionSeparatorVisible(
  sections: ReadonlyArray<{ readonly key: string; readonly label: string | null }>,
  sectionIndex: number,
  expanded: ExpandedSubsections,
): boolean {
  const section = sections[sectionIndex]
  if (!section?.label) return false
  if (isSectionExpanded(expanded, sectionStorageKey(section.key))) return true
  let skippedCollapsedSections = 0
  for (let index = sectionIndex - 1; index >= 0; index -= 1) {
    const previous = sections[index]
    if (!previous.label) continue
    if (isSectionExpanded(expanded, sectionStorageKey(previous.key))) return true
    skippedCollapsedSections += 1
    if (skippedCollapsedSections >= 2) break
  }
  return false
}

export function expandedSectionsForPath(path: string, expanded: ExpandedSubsections): ExpandedSubsections {
  let changed = false
  const next: ExpandedSubsections = { ...expanded }

  for (const section of sidebarSections) {
    if (!section.label) continue
    const key = sectionStorageKey(section.key)
    const items = sidebarNav.filter((item) => item.section === section.key)
    if (items.some((item) => pathnameMatchesNavItem(item.href, path)) && next[key] !== true) {
      next[key] = true
      changed = true
    }
  }

  return changed ? next : expanded
}

export function expandedNavForPath(
  path: string,
  expanded: ExpandedSubsections,
  navItems: readonly SidebarNavItem[] = sidebarNav,
): ExpandedSubsections {
  return expandedSectionsForPath(path, expandedSubsectionsForPath(path, expanded, navItems))
}

export interface TopBarBreadcrumb {
  label: string
  href?: string
}

export function resolveSidebarRoute(pathname: string): string {
  if (pathname === "/") return "/"
  const matched =
    sidebarNav
      .map((item) => item.href)
      .filter((route) => route !== "/")
      .sort((a, b) => b.length - a.length)
      .find((route) => pathname === route || pathname.startsWith(`${route}/`)) ?? null
  if (matched) return matched
  const firstSegment = pathname.split("/").filter(Boolean)[0]
  return firstSegment ? `/${firstSegment}` : "/"
}

function titleCaseRouteSegment(segment: string): string {
  return segment
    .split("-")
    .map((part) => (part.length > 0 ? `${part.charAt(0).toUpperCase()}${part.slice(1)}` : part))
    .join(" ")
}

export function fallbackPageLabel(route: string): string {
  return route.split("/").filter(Boolean).map(titleCaseRouteSegment).join(" / ")
}

export function sectionLabelForKey(sectionKey: string | undefined): string | null {
  if (!sectionKey || sectionKey === "overview") return null
  const section = sidebarSections.find((entry) => entry.key === sectionKey)
  return section?.label ?? null
}

export function buildTopBarBreadcrumbs(pathname: string, _searchParams?: URLSearchParams): TopBarBreadcrumb[] {
  if (pathname === "/") {
    return [{ label: "Dashboard" }]
  }

  if (pathname === "/getting-started") {
    return [{ label: "Dashboard", href: "/" }, { label: "Getting Started" }]
  }

  if (pathname.startsWith("/observability/traces/")) {
    const traceId = pathname.split("/").filter(Boolean).at(-1) ?? ""
    return [
      { label: "Operations" },
      { label: "Session Activity", href: "/observability/sessions" },
      { label: traceId ? `Trace ${traceId}` : "Trace" },
    ]
  }

  const matchedRoute = resolveSidebarRoute(pathname)
  const navItem = sidebarNav.find((item) => item.href === matchedRoute)
  const label = navItem?.label ?? fallbackPageLabel(matchedRoute)
  const sectionLabel = sectionLabelForKey(navItem?.section)
  const configSubsectionLabel =
    navItem?.section === "config" && navItem.subsection
      ? configSubsections.find((entry) => entry.key === navItem.subsection)?.label
      : null

  const crumbs: TopBarBreadcrumb[] = []
  if (sectionLabel) {
    crumbs.push({ label: sectionLabel })
  }
  if (configSubsectionLabel) {
    crumbs.push({ label: configSubsectionLabel })
  }
  crumbs.push({ label, href: matchedRoute })

  const segments = pathname.split("/").filter(Boolean)
  const matchedSegments = matchedRoute.split("/").filter(Boolean)
  if (segments.length > matchedSegments.length) {
    crumbs.push({ label: segments.slice(matchedSegments.length).join(" / ") })
  }

  return crumbs
}

export function commandPaletteSectionLabel(sectionKey: string | undefined, subsectionKey: string | undefined): string {
  if (sectionKey === "operations" && subsectionKey) {
    const sub = operationsSubsections.find((entry) => entry.key === subsectionKey)
    return sub ? `Operations · ${sub.label}` : "Operations"
  }
  if (sectionKey === "config" && subsectionKey) {
    const sub = configSubsections.find((entry) => entry.key === subsectionKey)
    return sub ? `Configuration · ${sub.label}` : "Configuration"
  }
  if (sectionKey === "config") return "Configuration"
  if (sectionKey === "identity") return "Identity & Access"
  if (sectionKey === "overview") return "Overview"
  if (sectionKey === "system") return "System"
  return sectionKey ?? "Other"
}

export function isEnterpriseNavRouteLocked(ctx: LicenseAccessContext, href: string): boolean {
  return isFeatureRouteLocked(ctx, href)
}

export function enterpriseFeatureAccessForHref(
  featureAccess: Partial<Record<License.FeatureFlagKey, FeatureAccess>>,
  href: string,
): FeatureAccess | null {
  const feature = findNavRouteFeature(href)
  if (!feature) return null

  const entry = License.FEATURE_CATALOG.find((item) => item.key === feature)
  const fallback: FeatureAccess = entry?.minTier === "community" ? "needs_community" : "needs_enterprise"
  return featureAccess[feature] ?? fallback
}
