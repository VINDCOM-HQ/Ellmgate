import type { ThreatFeedErrorCode } from "@vindcom/platform-core/enterprise-contracts/web-threat-feeds"
import { areaRequirement } from "#lib/access-permissions.ts"
export type ThreatFeedStatus = "never" | "ok" | "unchanged" | "error"
export type ThreatFeedFormat = "domains" | "hosts"

export interface ThreatFeedDiffView {
  readonly added: number
  readonly removed: number
  readonly addedSample: readonly string[]
  readonly removedSample: readonly string[]
  readonly invalidLines: number
  readonly safetyNetSkipped: number
}

export interface ThreatFeedItem {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly format: ThreatFeedFormat
  readonly enabled: boolean
  readonly autoActivate: boolean
  readonly refreshMinutes: number
  readonly lastFetchedAt: string | null
  readonly lastStatus: ThreatFeedStatus
  readonly lastErrorCode: ThreatFeedErrorCode | null
  readonly lastInvalidLines: number
  readonly active: { readonly sha256: string; readonly entryCount: number; readonly activatedAt: string | null } | null
  readonly pending: {
    readonly sha256: string
    readonly entryCount: number
    readonly diff: ThreatFeedDiffView | null
  } | null
}

const THREAT_FEED_ERROR_TEXT: Record<ThreatFeedErrorCode, string> = {
  invalid_url: "The feed address must be an https:// URL without a user name or password",
  blocked_address: "The feed address, or a redirect it sent, points to a private, local or metadata address",
  http_status: "The feed server did not return the feed",
  content_type: "The feed server did not return plain text",
  too_large: "The feed is larger than 20 MB",
  timeout: "The feed took longer than 30 seconds to download",
  network: "The feed server could not be reached",
  too_many_entries: "The feed lists more than 1,000,000 domains",
  empty_feed: "The feed contained no valid domains",
  settings_changed: "The feed settings changed while it was downloading. Refresh it again.",
  fetch_conflict: "The feed was activated or changed while this download was processed. Try again.",
  processing_failed: "The feed could not be processed",
  combined_too_large:
    "Fetched, but not activated: the combined threat feed list would be over its limit. Disable another feed or use a smaller list.",
  no_pending: "Fetched, but not activated: this feed has no pending update to activate",
  activation_failed:
    "Fetched, but not activated: the combined threat feed list could not be rebuilt. Nothing was changed.",
}

export function threatFeedErrorText(code: ThreatFeedErrorCode): string {
  return THREAT_FEED_ERROR_TEXT[code]
}

export interface ActiveThreatPack {
  readonly sha256: string
  readonly entryCount: number
  readonly updatedAt: string
}

export interface ThreatFeedForm {
  readonly name: string
  readonly url: string
  readonly format: ThreatFeedFormat
  readonly refreshMinutes: number
  readonly autoActivate: boolean
  readonly enabled: boolean
}

export const REFRESH_OPTIONS: readonly { readonly minutes: number; readonly label: string }[] = [
  { minutes: 60, label: "Every hour" },
  { minutes: 360, label: "Every 6 hours" },
  { minutes: 720, label: "Every 12 hours" },
  { minutes: 1440, label: "Every day" },
  { minutes: 10080, label: "Every week" },
]

export const EMPTY_FEED_FORM: ThreatFeedForm = Object.freeze({
  name: "",
  url: "",
  format: "domains",
  refreshMinutes: 1440,
  autoActivate: false,
  enabled: true,
})

const STATUS_LABELS: Record<ThreatFeedStatus, string> = {
  never: "Not fetched yet",
  ok: "Fetched",
  unchanged: "No changes",
  error: "Fetch failed",
}

const STATUS_BADGES: Record<ThreatFeedStatus, string> = {
  never: "badge-gray",
  ok: "badge-green",
  unchanged: "badge-blue",
  error: "badge-red",
}

const count = (value: number): string => value.toLocaleString("en-AU")

export function statusLabel(status: ThreatFeedStatus): string {
  return STATUS_LABELS[status]
}

export function statusBadge(status: ThreatFeedStatus): string {
  return STATUS_BADGES[status]
}

export function refreshLabel(minutes: number): string {
  return REFRESH_OPTIONS.find((option) => option.minutes === minutes)?.label ?? `Every ${count(minutes)} minutes`
}

export function formatLabel(format: ThreatFeedFormat): string {
  return format === "hosts" ? "Hosts file" : "Domain list"
}

export function pendingSummary(feed: ThreatFeedItem): string {
  if (!feed.pending) return ""
  const diff = feed.pending.diff
  const base = `${count(feed.pending.entryCount)} domains waiting for review`
  if (!diff) return base
  const changes = `${count(diff.added)} added, ${count(diff.removed)} removed`
  const skipped = [
    diff.invalidLines > 0 ? `${count(diff.invalidLines)} unreadable lines skipped` : "",
    diff.safetyNetSkipped > 0 ? `${count(diff.safetyNetSkipped)} safety net domains ignored` : "",
  ].filter(Boolean)
  return [base, changes, ...skipped].join(", ")
}

export function activeSummary(pack: ActiveThreatPack | null, feeds: readonly ThreatFeedItem[]): string {
  const activeFeeds = feeds.filter((feed) => feed.enabled && feed.active).length
  if (!pack) return "No threat feed is active. Fetch a feed, review the counts, then select Activate."
  const noun = activeFeeds === 1 ? "feed" : "feeds"
  return `Blocking ${count(pack.entryCount)} domains from ${activeFeeds} ${noun}.`
}

export function feedFormFrom(feed: ThreatFeedItem): ThreatFeedForm {
  return {
    name: feed.name,
    url: feed.url,
    format: feed.format,
    refreshMinutes: feed.refreshMinutes,
    autoActivate: feed.autoActivate,
    enabled: feed.enabled,
  }
}

export function feedRequestBody(form: ThreatFeedForm): ThreatFeedForm {
  return { ...form, name: form.name.trim(), url: form.url.trim() }
}

export function canSubmitFeed(form: ThreatFeedForm): boolean {
  const url = form.url.trim()
  return form.name.trim().length > 0 && url.startsWith("https://") && url.length > "https://".length
}

export function shortHash(sha256: string): string {
  return sha256.slice(0, 12)
}

export type ThreatFeedAccess = { readonly view: boolean; readonly manage: boolean }

function holds(flags: Readonly<Record<string, boolean>> | undefined, requirement: string | readonly string[]): boolean {
  const permissions = typeof requirement === "string" ? [requirement] : requirement
  return permissions.some((permission) => flags?.[permission] === true)
}

export function threatFeedAccess(
  licensed: boolean,
  flags: Readonly<Record<string, boolean>> | undefined,
): ThreatFeedAccess {
  return {
    view: licensed && holds(flags, areaRequirement("security", "GET")),
    manage: licensed && holds(flags, areaRequirement("security", "POST")),
  }
}
