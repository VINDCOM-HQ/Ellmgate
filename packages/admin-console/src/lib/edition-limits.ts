import { z } from "zod"
import { COMMUNITY_EDITION_LIMITS } from "@vindcom/platform-core/pricing/edition-limits"

export const EDITIONS = ["community", "enterprise"] as const
export const Edition = z.enum(EDITIONS)
export type Edition = z.infer<typeof Edition>

export const LIMITED_RESOURCES = ["models", "customPersonas", "policies"] as const
export const LimitedResource = z.enum(LIMITED_RESOURCES)
export type LimitedResource = z.infer<typeof LimitedResource>

export type EditionLimits = Readonly<Record<LimitedResource, number | null>>

export const EDITION_LIMITS: Readonly<Record<Edition, EditionLimits>> = {
  community: { ...COMMUNITY_EDITION_LIMITS },
  enterprise: { models: null, customPersonas: null, policies: null },
}

export const PAUSED_OVER_LIMIT: Readonly<Record<LimitedResource, boolean>> = {
  models: true,
  customPersonas: true,
  policies: false,
}

export const LICENSE_ACTIVATION_HREF = "/license#license-activation"

export const EDITION_LIMIT_REQUIREMENT = "edition_limit"

export type EditionLicence = { readonly licensed: boolean; readonly tier: string }

export function editionOf(licence: EditionLicence): Edition {
  return licence.licensed && licence.tier === "enterprise" ? "enterprise" : "community"
}

export function limitOf(edition: Edition, resource: LimitedResource): number | null {
  return EDITION_LIMITS[edition][resource]
}

export function allowsAdding(limit: number | null, current: number, adding: number): boolean {
  return limit === null || adding <= 0 || current + adding <= limit
}

export function atLimit(limit: number | null, current: number): boolean {
  return limit !== null && current >= limit
}

export type RankedItem = { readonly id: string; readonly createdAt: Date | string }

function timeOf(value: Date | string): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time
}

function oldestFirst(a: RankedItem, b: RankedItem): number {
  const byTime = timeOf(a.createdAt) - timeOf(b.createdAt)
  if (byTime !== 0 && !Number.isNaN(byTime)) return byTime
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

export function pausedIds(
  items: readonly RankedItem[],
  limit: number | null,
  pinnedIds: readonly string[] = [],
): ReadonlySet<string> {
  if (limit === null || items.length <= limit) return new Set()
  const present = new Set(items.map((item) => item.id))
  const pinned = [...new Set(pinnedIds.filter((id) => present.has(id)))]
  const pinnedSet = new Set(pinned)
  const ranked = [...items]
    .filter((item) => !pinnedSet.has(item.id))
    .sort(oldestFirst)
    .map((item) => item.id)
  const kept = new Set([...pinned, ...ranked].slice(0, limit))
  return new Set(items.filter((item) => !kept.has(item.id)).map((item) => item.id))
}

const NOUNS: Readonly<Record<LimitedResource, { readonly one: string; readonly many: string }>> = {
  models: { one: "model", many: "models" },
  customPersonas: { one: "custom persona", many: "custom personas" },
  policies: { one: "policy", many: "policies" },
}

export function nounFor(resource: LimitedResource, count: number): string {
  return count === 1 ? NOUNS[resource].one : NOUNS[resource].many
}

export function usageLabel(resource: LimitedResource, count: number, limit: number): string {
  return `${count} of ${limit} ${nounFor(resource, limit)}`
}

export const ACTIVATE_ENTERPRISE_LABEL = "Activate Enterprise to add more"

export function limitReachedLine(resource: LimitedResource, limit: number): string {
  const line = `Community Edition includes up to ${limit} ${nounFor(resource, limit)}.`
  return PAUSED_OVER_LIMIT[resource] ? line : `${line} Every existing one stays enforced.`
}

export const PAUSED_BADGE = "Paused"

function overLimit(resource: LimitedResource, limit: number): string {
  return `the Community limit of ${limit} ${nounFor(resource, limit)}`
}

export function pausedReason(resource: LimitedResource, limit: number): string {
  return `Over ${overLimit(resource, limit)}`
}

export function pausedLabel(resource: LimitedResource, limit: number): string {
  return `${PAUSED_BADGE}: over ${overLimit(resource, limit)}`
}

export function refusalMessage(resource: LimitedResource, limit: number): string {
  return `Community Edition allows up to ${limit} ${nounFor(resource, limit)}. Remove one, or activate Enterprise to add more.`
}

export function importRefusalMessage(resource: LimitedResource, limit: number): string {
  return `This pack would go past the Community Edition limit of ${limit} ${nounFor(resource, limit)}, so this section was not imported. Activate Enterprise to import it.`
}

export const EditionLimitUsage = z.strictObject({
  edition: Edition,
  resource: LimitedResource,
  limit: z.number().int().min(0).nullable(),
  count: z.number().int().min(0),
  pausedIds: z.array(z.string().uuid()),
})
export type EditionLimitUsage = z.infer<typeof EditionLimitUsage>

export type EditionLimitView = {
  readonly usage: string | null
  readonly addLocked: boolean
  readonly lockedLine: string | null
}

export function editionLimitView(usage: EditionLimitUsage | null): EditionLimitView {
  if (usage === null || usage.limit === null) return { usage: null, addLocked: false, lockedLine: null }
  const locked = atLimit(usage.limit, usage.count)
  return {
    usage: usageLabel(usage.resource, usage.count, usage.limit),
    addLocked: locked,
    lockedLine: locked ? limitReachedLine(usage.resource, usage.limit) : null,
  }
}
