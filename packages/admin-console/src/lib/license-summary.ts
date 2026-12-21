import { z } from "zod"
import type { License } from "@vindcom/platform-core/schemas/license"
import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"

export const EDITIONS_PAGE_URL = "https://ellmgate.ai/pricing"

export const LICENSING_DOCS_URL = "https://docs.ellmgate.ai/platform/licensing-and-activation/"

export const EXPIRY_WARNING_DAYS = 14

const DAY_MS = 86_400_000

export type LicenseTone = "green" | "amber" | "red" | "gray"

export type LicenseSummaryInput = {
  readonly tier: string
  readonly licensed: boolean
  readonly status: string
  readonly expiresAt: string | null
  readonly gracePeriodUntil: string | null
}

export type LicenseStanding = {
  readonly edition: string
  readonly statusLabel: string | null
  readonly tone: LicenseTone
  readonly summary: string
}

type CatalogEntry = {
  readonly key: License.FeatureFlagKey
  readonly label: string
  readonly minTier: string
}

export type FeatureGroup = {
  readonly id: string
  readonly label: string
  readonly features: readonly string[]
}

const ENDED_STATUSES: ReadonlySet<string> = new Set(["expired", "suspended", "revoked"])

export function editionLabel(tier: string): string {
  return tier === "enterprise" ? "Enterprise" : "Community"
}

export function hasStoredLicence(input: Pick<LicenseSummaryInput, "licensed" | "status">): boolean {
  return input.licensed || ENDED_STATUSES.has(input.status)
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString()
}

export function licenseStanding(input: LicenseSummaryInput): LicenseStanding {
  const edition = editionLabel(input.tier)
  if (input.status === "grace_period" && input.licensed) {
    const ends = input.gracePeriodUntil ? ` on ${formatDate(input.gracePeriodUntil)}` : ""
    return {
      edition,
      statusLabel: "Grace period",
      tone: "amber",
      summary: `Expired. Features stay on until the grace period ends${ends}. Renew before then.`,
    }
  }
  if (input.status === "expired") {
    return { edition, statusLabel: "Expired", tone: "red", summary: "Agent sessions are blocked until a valid licence is activated." }
  }
  if (input.status === "suspended" || input.status === "revoked") {
    const statusLabel = input.status === "revoked" ? "Revoked" : "Suspended"
    return { edition, statusLabel, tone: "red", summary: "Licensed features are off. Activate a valid licence to restore them." }
  }
  if (!input.licensed) {
    return {
      edition: "Not activated",
      statusLabel: null,
      tone: "gray",
      summary: "Activate Community to start. Until then the gateway refuses model traffic.",
    }
  }
  if (input.tier === "enterprise") {
    return { edition, statusLabel: "Active", tone: "green", summary: "Every Enterprise feature is on." }
  }
  return { edition, statusLabel: "Active", tone: "green", summary: "Enterprise features stay locked until Enterprise is activated." }
}

export function daysUntilExpiry(expiresAt: string | null, nowMs: number): number | null {
  if (!expiresAt) return null
  return Math.ceil((new Date(expiresAt).getTime() - nowMs) / DAY_MS)
}

export function expiryWarning(input: LicenseSummaryInput, nowMs: number): string | null {
  if (!input.licensed || input.status !== "active") return null
  const days = daysUntilExpiry(input.expiresAt, nowMs)
  if (days === null || days <= 0 || days > EXPIRY_WARNING_DAYS) return null
  return `Expires in ${days} day${days === 1 ? "" : "s"}. Renew before then.`
}

export function expiryLabel(input: LicenseSummaryInput): string {
  if (!hasStoredLicence(input)) return "—"
  return input.expiresAt ? formatDate(input.expiresAt) : "Never"
}

export function enabledFeatureLabels(
  catalog: readonly CatalogEntry[],
  access: Partial<Record<License.FeatureFlagKey, FeatureAccess>>,
): string[] {
  return catalog.filter((entry) => access[entry.key] === "available").map((entry) => entry.label)
}

const ENTERPRISE_GROUPS: ReadonlyArray<{ id: string; label: string; keys: readonly License.FeatureFlagKey[] }> = [
  {
    id: "identity-security",
    label: "Identity and security",
    keys: ["oidcSso", "basicSecretScanning", "dataProtection", "shadowAi", "webThreatFeeds"],
  },
  {
    id: "audit-observability",
    label: "Audit and observability",
    keys: [
      "auditTrail",
      "auditExport",
      "siemExport",
      "sessionObservability",
      "observabilityExplore",
      "observabilityLogs",
      "observabilityAlerts",
      "gatewayRequestLog",
    ],
  },
  {
    id: "agents-models",
    label: "Agents and models",
    keys: ["advisor", "customModels", "evaluations", "botHosts", "documentRendering", "hiveMind"],
  },
  { id: "support", label: "Support", keys: ["prioritySupport"] },
]

export const ENTERPRISE_SCALE_GROUP: FeatureGroup = {
  id: "scale",
  label: "Scale",
  features: ["Unlimited models, custom personas and policies"],
}

const COMING_SOON: ReadonlySet<License.FeatureFlagKey> = new Set(["hiveMind"])

export const ENTERPRISE_GROUP_KEYS: ReadonlyArray<License.FeatureFlagKey> = ENTERPRISE_GROUPS.flatMap((group) => group.keys)

function additionLabel(entry: CatalogEntry): string {
  return COMING_SOON.has(entry.key) ? `${entry.label} (coming soon)` : entry.label
}

export function enterpriseAdditions(catalog: readonly CatalogEntry[]): FeatureGroup[] {
  const enterprise = new Map(catalog.filter((entry) => entry.minTier === "enterprise").map((entry) => [entry.key, entry]))
  const grouped = ENTERPRISE_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    features: group.keys.flatMap((key) => {
      const entry = enterprise.get(key)
      return entry ? [additionLabel(entry)] : []
    }),
  }))
  const placed = new Set<License.FeatureFlagKey>(ENTERPRISE_GROUP_KEYS)
  const other = [...enterprise.values()].filter((entry) => !placed.has(entry.key)).map(additionLabel)
  const withOther = other.length > 0 ? [...grouped, { id: "other", label: "More", features: other }] : grouped
  return [ENTERPRISE_SCALE_GROUP, ...withOther.filter((group) => group.features.length > 0)]
}

const ActivationContextSchema = z.object({ companyName: z.string().trim().min(1).max(256) }).passthrough()

export function licenseHolderName(activationContext: unknown, tenantName: string | null | undefined): string | null {
  const parsed = ActivationContextSchema.safeParse(activationContext)
  if (parsed.success) return parsed.data.companyName
  const fallback = tenantName?.trim()
  return fallback ? fallback : null
}
