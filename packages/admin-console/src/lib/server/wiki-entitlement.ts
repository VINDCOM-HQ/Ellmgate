import { License } from "@vindcom/platform-core/schemas/license"
import { ENTERPRISE_INTELLIGENCE_NAV } from "#lib/enterprise-intelligence-nav.ts"
import { sidebarNav } from "#lib/sidebar-nav.ts"

export const WIKI_FEATURE: License.FeatureFlagKey = "hiveMind"

export const WIKI_FEATURE_LABEL = "HiveMind Wiki"

function navPathname(href: string): string {
  return href.split("?")[0] ?? href
}

export const WIKI_ADMIN_PATHS: readonly string[] = [
  ...new Set([
    ...ENTERPRISE_INTELLIGENCE_NAV.map((item) => item.href),
    ...sidebarNav.filter((item) => item.section === "enterprise-intelligence").map((item) => navPathname(item.href)),
    "/wiki/settings",
  ]),
]

export type WikiAdminPath = string

export const WIKI_ENTITLEMENT_DENY_MESSAGE = "Enterprise licence with the HiveMind Wiki entitlement is required"

export function wikiFeatureAllowed(features: License.Features): boolean {
  return License.hasFeature(features, WIKI_FEATURE)
}

export function wikiLayoutDenyReason(input: { hasTenantSession: boolean; features: License.Features }): string | null {
  if (!input.hasTenantSession) return WIKI_ENTITLEMENT_DENY_MESSAGE
  if (!wikiFeatureAllowed(input.features)) return WIKI_ENTITLEMENT_DENY_MESSAGE
  return null
}

export function isWikiAdminPath(pathname: string): boolean {
  const normalized = pathname.split("?")[0] ?? pathname
  if (normalized === "/wiki" || normalized.startsWith("/wiki/")) return true
  return false
}
