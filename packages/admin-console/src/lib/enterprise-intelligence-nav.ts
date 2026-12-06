export type EnterpriseIntelligenceNavItem = {
  href: string
  label: string
  group: "knowledge" | "governance" | "operations"
  adminOnly: boolean
}

export const ENTERPRISE_INTELLIGENCE_NAV: readonly EnterpriseIntelligenceNavItem[] = [
  { href: "/wiki/overview", label: "Overview", group: "knowledge", adminOnly: false },
  { href: "/wiki", label: "Wiki", group: "knowledge", adminOnly: false },
  { href: "/wiki/graph", label: "Knowledge Graph", group: "knowledge", adminOnly: false },
  { href: "/wiki/source-compiler", label: "Source Compiler", group: "knowledge", adminOnly: false },
  { href: "/wiki/review", label: "Review Queue", group: "governance", adminOnly: true },
  { href: "/wiki/policy", label: "Access & Policies", group: "governance", adminOnly: false },
  { href: "/wiki/audit", label: "Audit", group: "governance", adminOnly: true },
  { href: "/wiki/activity", label: "Activity", group: "governance", adminOnly: false },
  { href: "/wiki/operations/runtime", label: "Runtime", group: "operations", adminOnly: false },
  { href: "/wiki/operations/retrieval", label: "Retrieval & Embeddings", group: "operations", adminOnly: false },
  { href: "/wiki/operations/librarian", label: "Librarian", group: "operations", adminOnly: false },
  { href: "/wiki/operations/sessions", label: "Sessions", group: "operations", adminOnly: false },
]

export const ENTERPRISE_INTELLIGENCE_GROUPS = [
  { key: "knowledge", label: "Knowledge" },
  { key: "governance", label: "Governance" },
  { key: "operations", label: "Operations" },
] as const

export function visibleEnterpriseIntelligenceNav(isAdmin: boolean): EnterpriseIntelligenceNavItem[] {
  return ENTERPRISE_INTELLIGENCE_NAV.filter((item) => !item.adminOnly || isAdmin)
}

export function isEnterpriseIntelligenceNavActive(href: string, pathname: string): boolean {
  if (href === "/wiki") return pathname === "/wiki"
  return pathname === href || pathname.startsWith(`${href}/`)
}
