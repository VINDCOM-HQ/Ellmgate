import type { z } from "zod"
import type { WebSearchPolicy } from "../schemas/web-search-policy"
import type { ConsoleAuditSink, ConsoleLogger } from "./console-host"

export const THREAT_FEED_ERROR_CODES = [
  "invalid_url",
  "blocked_address",
  "http_status",
  "content_type",
  "too_large",
  "timeout",
  "network",
  "too_many_entries",
  "empty_feed",
  "settings_changed",
  "fetch_conflict",
  "processing_failed",
  "combined_too_large",
  "no_pending",
  "activation_failed",
] as const

export type ThreatFeedErrorCode = (typeof THREAT_FEED_ERROR_CODES)[number]

export type ThreatFeedView = {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly format: "domains" | "hosts"
  readonly enabled: boolean
  readonly autoActivate: boolean
  readonly refreshMinutes: number
  readonly lastFetchedAt: string | null
  readonly lastStatus: "never" | "ok" | "unchanged" | "error"
  readonly lastErrorCode: ThreatFeedErrorCode | null
  readonly lastInvalidLines: number
  readonly active: { readonly sha256: string; readonly entryCount: number; readonly activatedAt: string | null } | null
  readonly pending: { readonly sha256: string; readonly entryCount: number; readonly diff: unknown } | null
}

export type ActivePackView = { readonly sha256: string; readonly entryCount: number; readonly updatedAt: string }

export type ThreatFeedListing = {
  readonly feeds: ThreatFeedView[]
  readonly activePack: ActivePackView | null
}

export type ThreatFeedRefreshView = {
  readonly status: "ok" | "unchanged" | "error"
  readonly activated: boolean
  readonly errorCode: ThreatFeedErrorCode | null
  readonly feed: ThreatFeedView
}

export type ThreatFeedSweepResult = {
  readonly considered: number
  readonly refreshed: number
  readonly failed: number
  readonly skipped: number
}

export type WebThreatFeedsHost<SafetyNet> = {
  readonly logger: ConsoleLogger
  readonly userAgent: string
  readonly safetyNet: () => Promise<SafetyNet>
  readonly licensed: (tenantId: string) => Promise<boolean>
  readonly publishConfigChanged: (tenantId: string) => void
}

export type WebThreatFeedsConsole<Pack> = {
  readonly createSchema: z.ZodType<unknown>
  readonly updateSchema: z.ZodType<unknown>
  readonly list: (tenantId: string) => Promise<ThreatFeedListing>
  readonly get: (tenantId: string, feedId: string | undefined) => Promise<ThreatFeedView>
  readonly create: (tenantId: string, input: unknown, audit: ConsoleAuditSink) => Promise<ThreatFeedView>
  readonly update: (
    tenantId: string,
    feedId: string | undefined,
    input: unknown,
    audit: ConsoleAuditSink,
  ) => Promise<ThreatFeedView>
  readonly remove: (tenantId: string, feedId: string | undefined, audit: ConsoleAuditSink) => Promise<{ id: string }>
  readonly activate: (tenantId: string, feedId: string | undefined, audit: ConsoleAuditSink) => Promise<ThreatFeedView>
  readonly refresh: (
    tenantId: string,
    feedId: string | undefined,
    audit: ConsoleAuditSink,
  ) => Promise<ThreatFeedRefreshView>
  readonly packRef: (tenantId: string) => Promise<WebSearchPolicy.ThreatFeedPackRef | null>
  readonly tenantPackBytes: (tenantId: string, sha256: string) => Promise<Uint8Array | null>
  readonly combinedPackBytes: (sha256: string) => Promise<Uint8Array | null>
  readonly activePack: (tenantId: string) => Promise<Pack | null>
  readonly sweep: () => Promise<ThreatFeedSweepResult>
}

export type WebThreatFeedsConsoleFactory<SafetyNet, Pack> = (
  host: WebThreatFeedsHost<SafetyNet>,
) => WebThreatFeedsConsole<Pack>
