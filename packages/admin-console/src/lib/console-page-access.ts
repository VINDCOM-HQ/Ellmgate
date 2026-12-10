import { configurationReaders } from "./access-permissions"
import { canViewSidebarNavItem, isPathActive, sidebarNav, type SidebarNavItem } from "./sidebar-nav"

export type PageRequirement =
  | { readonly kind: "signed_in"; readonly reason: string }
  | { readonly kind: "permission"; readonly item: SidebarNavItem }

const SIGNED_IN_PAGES: Readonly<Record<string, string>> = {
  "/": "dashboard",
  "/getting-started": "setup checklist, filtered per permission",
  "/account": "the signed-in person's own connected accounts",
  "/sessions": "session exports the person owns or was granted",
  "/wiki": "Enterprise wiki; Enterprise licence plus per-user ABAC",
  "/observability/sealed-content": "old link; redirects to session observability, which checks its own permissions",
  "/login": "sign-in flow",
  "/setup": "first-run setup",
  "/auth": "sign-in callback",
}

const UNLISTED_PAGES: readonly SidebarNavItem[] = [
  { href: "/pricing", label: "Pricing", icon: "cpu", anyOfPermissions: configurationReaders("ai") },
  {
    href: "/market-intelligence",
    label: "Market intelligence",
    icon: "cpu",
    anyOfPermissions: configurationReaders("ai"),
  },
  { href: "/branding", label: "Branding", icon: "settings", anyOfPermissions: configurationReaders("platform") },
  {
    href: "/observability/traces",
    label: "Trace",
    icon: "gauge",
    anyOfPermissions: ["view_observability_dashboards", "view_operational_logs"],
  },
]

function pathnameOf(href: string): string {
  return new URL(href, "http://localhost").pathname
}

export function gatedPages(): readonly SidebarNavItem[] {
  return [...sidebarNav, ...UNLISTED_PAGES]
    .filter((item) => item.href !== "/")
    .filter((item) => item.permission !== undefined || (item.anyOfPermissions ?? []).length > 0)
}

export function pagePermissions(item: SidebarNavItem): readonly string[] {
  return [...(item.permission ? [item.permission] : []), ...(item.anyOfPermissions ?? [])]
}

function gatedItems(pathname: string): readonly SidebarNavItem[] {
  return gatedPages().filter((item) => isPathActive(pathnameOf(item.href), pathname))
}

function signedInReason(pathname: string): string | null {
  const match = Object.keys(SIGNED_IN_PAGES)
    .filter((prefix) => (prefix === "/" ? pathname === "/" : isPathActive(prefix, pathname)))
    .sort((left, right) => right.length - left.length)[0]
  return match === undefined ? null : (SIGNED_IN_PAGES[match] ?? null)
}

export function pageRequirement(pathname: string): PageRequirement | null {
  const items = gatedItems(pathname)
  const mostSpecific = [...items].sort((left, right) => pathnameOf(right.href).length - pathnameOf(left.href).length)[0]
  if (mostSpecific) return { kind: "permission", item: mostSpecific }
  const reason = signedInReason(pathname)
  return reason === null ? null : { kind: "signed_in", reason }
}

export function consolePageAllowed(pathname: string, flags: Readonly<Record<string, boolean>>): boolean {
  const requirement = pageRequirement(pathname)
  if (requirement === null) return false
  if (requirement.kind === "signed_in") return true
  const candidates = gatedItems(pathname).filter((item) => pathnameOf(item.href) === pathnameOf(requirement.item.href))
  return candidates.some((item) => canViewSidebarNavItem(item, { ...flags }))
}
