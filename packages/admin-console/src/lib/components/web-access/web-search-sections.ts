import { z } from "zod"
import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"
import { threatFeedAccess } from "./threat-feed-view"
import type { WebSearchPolicyForm } from "./web-search-policy-form"

export const WEB_SEARCH_SECTION_IDS = [
  "rules",
  "domains",
  "privacy",
  "test",
  "threat-feeds",
  "search-service",
  "activity",
] as const

export type WebSearchSectionId = (typeof WEB_SEARCH_SECTION_IDS)[number]

export interface WebSearchSection {
  readonly id: WebSearchSectionId
  readonly label: string
}

export interface WebSearchPageAccess {
  readonly canSave: boolean
  readonly canTestDomains: boolean
  readonly canSeeActivity: boolean
  readonly canSeeSearchService: boolean
  readonly threatFeeds: boolean
}

export const POLICY_SECTION_IDS: ReadonlySet<WebSearchSectionId> = new Set(["rules", "domains", "privacy"])

export const READ_ONLY_NOTE = "Read only. Saving needs the Manage AI configuration permission."

const SEARCH_SERVICE_PERMISSIONS = ["manage_ai", "view_configuration"] as const

const PageDataSchema = z.object({
  licenseFeatureAccess: z.record(z.string(), z.unknown()).nullish(),
  permissionFlags: z.record(z.string(), z.unknown()).nullish(),
})

type PageData = z.infer<typeof PageDataSchema>

function pageDataOf(data: unknown): PageData {
  const parsed = PageDataSchema.safeParse(data)
  return parsed.success ? parsed.data : { licenseFeatureAccess: null, permissionFlags: null }
}

function grantedFlags(flags: PageData["permissionFlags"]): Readonly<Record<string, boolean>> {
  return Object.fromEntries(Object.entries(flags ?? {}).filter(([, value]) => value === true).map(([key]) => [key, true]))
}

export function webThreatFeedsAvailable(data: unknown): boolean {
  const access = toFeatureAccess(pageDataOf(data).licenseFeatureAccess?.webThreatFeeds, "needs_enterprise")
  return isFeatureLicensed(access)
}

export function webSearchPageAccess(data: unknown): WebSearchPageAccess {
  const flags = grantedFlags(pageDataOf(data).permissionFlags)
  const manageAi = flags.manage_ai === true
  return {
    canSave: manageAi,
    canTestDomains: manageAi,
    canSeeActivity: manageAi,
    canSeeSearchService: SEARCH_SERVICE_PERMISSIONS.some((permission) => flags[permission] === true),
    threatFeeds: threatFeedAccess(webThreatFeedsAvailable(data), flags).view,
  }
}

export function webSearchSections(access: WebSearchPageAccess): readonly WebSearchSection[] {
  const optional: readonly (WebSearchSection & { readonly shown: boolean })[] = [
    { id: "test", label: "Test a domain", shown: access.canTestDomains },
    { id: "threat-feeds", label: "Threat feeds", shown: access.threatFeeds },
    { id: "search-service", label: "Search service", shown: access.canSeeSearchService },
    { id: "activity", label: "Activity", shown: access.canSeeActivity },
  ]
  return [
    { id: "rules", label: "Rules" },
    { id: "domains", label: "Domains" },
    { id: "privacy", label: "Privacy & local access" },
    ...optional.filter((section) => section.shown).map(({ id, label }) => ({ id, label })),
  ]
}

export function sectionFromHash(hash: string, sections: readonly WebSearchSection[]): WebSearchSectionId {
  const id = hash.replace(/^#/, "")
  return sections.find((section) => section.id === id)?.id ?? "rules"
}

export function savedPolicyState(saved: Pick<WebSearchPolicyForm, "enabled" | "enforcement">): {
  readonly label: string
  readonly tone: "badge-green" | "badge-amber" | "badge-gray"
} {
  if (!saved.enabled) return { label: "Off", tone: "badge-gray" }
  return saved.enforcement === "enforce"
    ? { label: "Enforced", tone: "badge-green" }
    : { label: "Observe only", tone: "badge-amber" }
}
