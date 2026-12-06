import { errorCodeOf } from "@vindcom/platform-core/http/error-body"
import type { McpServerDiscoverySummary } from "./mcp-server-types"

export interface McpToolDiscoveryResponse {
  readonly ok: boolean
  readonly status: number
  readonly body: unknown
}

export type McpToolDiscoveryTone = "success" | "warning" | "error"

export interface McpToolDiscoveryReport {
  readonly message: string
  readonly tone: McpToolDiscoveryTone
  readonly needsAttention: boolean
  readonly needsObservationCredential: boolean
}

export interface McpServerDiscoveryHealth {
  readonly label: string
  readonly badgeClass: string
  readonly title: string
  readonly needsAttention: boolean
}

export interface McpToolInventoryView {
  readonly label: string
  readonly badgeClass: string
  readonly title: string
  readonly discovered: boolean
}

export interface McpToolsColumnBadge {
  readonly label: string
  readonly badgeClass: string
  readonly title: string
  readonly opensToolAccess: boolean
}

const TOOL_ACCESS_HINT = "Select this to see them and choose which ones are offered."

interface FailureCopy {
  readonly message: string
  readonly tone: McpToolDiscoveryTone
}

const FAILURE_COPY: Record<string, FailureCopy> = {
  not_found: { message: "no longer exists. Reload the page.", tone: "error" },
  not_remote: {
    message: "is not a remote server with an HTTPS endpoint, so its tools cannot be listed.",
    tone: "error",
  },
  invalid_slug: { message: "needs a valid slug before its tool names can be minted.", tone: "error" },
  awaiting_credential: {
    message:
      "signs each user in individually, so it needs an observation credential before its tools can be listed. Supply one and refresh again.",
    tone: "warning",
  },
  observer_unresolved: {
    message: "could not attribute the refresh to a signed-in administrator. Sign in to the console and try again.",
    tone: "error",
  },
  observed_not_applicable: {
    message: "is listed by the console itself, so an observed catalogue is not accepted for it.",
    tone: "error",
  },
  blocked_target: { message: "must resolve to a public HTTPS address before it can be reached.", tone: "error" },
  auth_required: { message: "refused the discovery credential. Check the credential and try again.", tone: "error" },
  unreachable: { message: "could not be reached. Check the endpoint and try again.", tone: "error" },
  protocol_error: { message: "did not return a valid tool listing.", tone: "error" },
}

const UNKNOWN_FAILURE: FailureCopy = {
  message: "could not be refreshed. Check the endpoint and try again.",
  tone: "error",
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function readWhole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

const AWAITING_CREDENTIAL_CODE = "awaiting_credential"

function failureCode(body: unknown): string | null {
  return errorCodeOf(body)
}

function failureCopy(code: string | null): FailureCopy {
  if (code === null) return UNKNOWN_FAILURE
  return FAILURE_COPY[code] ?? UNKNOWN_FAILURE
}

function successParts(data: Record<string, unknown>): string[] {
  const added = readCount(data.added)
  const removed = readCount(data.removed)
  const rejected = readCount(data.rejected)
  const drifted = readCount(data.definitionDrift) + readCount(data.descriptionDrift)
  const unchanged = readWhole(data.unchanged)

  const parts: string[] = []
  if (added > 0) parts.push(`${added} added`)
  if (removed > 0) parts.push(`${removed} removed`)
  if (drifted > 0) parts.push(`${drifted} changed definition`)
  if (rejected > 0) parts.push(`${rejected} rejected`)
  if (unchanged > 0) parts.push(`${unchanged} unchanged`)
  return parts
}

export function describeMcpToolDiscovery(
  serverName: string,
  response: McpToolDiscoveryResponse,
): McpToolDiscoveryReport {
  if (!response.ok) {
    const code = failureCode(response.body)
    const copy = failureCopy(code)
    return {
      message: `${serverName} ${copy.message}`,
      tone: copy.tone,
      needsAttention: true,
      needsObservationCredential: code === AWAITING_CREDENTIAL_CODE,
    }
  }

  const data = readRecord(readRecord(response.body)?.data) ?? {}
  const parts = successParts(data)
  const added = readCount(data.added)
  const truncated = data.truncated === true
  const needsAttention = parts.length === 0 || truncated || readCount(data.removed) > 0 || readCount(data.rejected) > 0

  if (parts.length === 0) {
    return {
      message: `${serverName} returned no tools. It stays unusable until it lists at least one.`,
      tone: "warning",
      needsAttention: true,
      needsObservationCredential: false,
    }
  }

  const truncation = truncated ? " The listing was truncated, so it is not complete." : ""
  const approval = added > 0 ? " New tools are offered straight away, within each person's access rules." : ""
  return {
    message: `${serverName}: ${parts.join(", ")}.${truncation}${approval}`,
    tone: "success",
    needsAttention,
    needsObservationCredential: false,
  }
}

const CONSOLE_DISCOVERABLE_CREDENTIAL_MODES = ["none", "tenant_shared"] as const

const MINUTE_MS = 60_000

const HOUR_MS = 60 * MINUTE_MS

const DAY_MS = 24 * HOUR_MS

const GENERIC_DISCOVERY_FAILURE = "The last attempt to list this server's tools did not succeed."

function consoleDiscovers(credentialMode: string): boolean {
  return CONSOLE_DISCOVERABLE_CREDENTIAL_MODES.some((mode) => mode === credentialMode)
}

function parseInstant(value: string | null | undefined): Date | null {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function countLabel(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`
}

function describeDuration(ms: number): string {
  if (ms >= DAY_MS) return countLabel(Math.round(ms / DAY_MS), "day")
  if (ms >= HOUR_MS) return countLabel(Math.round(ms / HOUR_MS), "hour")
  if (ms >= MINUTE_MS) return countLabel(Math.round(ms / MINUTE_MS), "minute")
  return "under a minute"
}

function describeAgo(at: Date | null, now: Date): string | null {
  if (!at) return null
  const elapsed = now.getTime() - at.getTime()
  return elapsed < MINUTE_MS ? "just now" : `${describeDuration(elapsed)} ago`
}

function describeWait(at: Date | null, now: Date): string {
  if (!at) return "shortly"
  const remaining = at.getTime() - now.getTime()
  return remaining <= MINUTE_MS ? "shortly" : `in ${describeDuration(remaining)}`
}

function attemptLabel(count: number): string {
  const whole = readWhole(count)
  if (whole <= 1) return "The first attempt failed."
  return `${whole} attempts in a row have failed.`
}

export function describeMcpDiscoveryHealth(input: {
  discovery: McpServerDiscoverySummary | null | undefined
  credentialMode: string
  now?: Date
}): McpServerDiscoveryHealth | null {
  const now = input.now ?? new Date()
  const discovery = input.discovery ?? null
  const lastSyncedAt = parseInstant(discovery?.lastSyncedAt)

  if (!consoleDiscovers(input.credentialMode)) {
    if (lastSyncedAt) return null
    return {
      label: "Listed per person",
      badgeClass: "badge-amber",
      needsAttention: false,
      title:
        "This server authenticates every person separately. Its catalogue is recorded from the gateway the first time one of your people signs in to it from their own client, so no action is needed here.",
    }
  }

  if (discovery === null || (discovery.status === "pending" && discovery.lastAttemptedAt === null)) {
    return {
      label: "Discovery queued",
      badgeClass: "badge-amber",
      needsAttention: false,
      title: "The console lists this server's tools automatically. The first run happens within a minute.",
    }
  }

  if (discovery.status === "synced") return null

  const retry = `The console tries again ${describeWait(parseInstant(discovery.nextAttemptAt), now)}.`
  const reason = discovery.syncError ?? GENERIC_DISCOVERY_FAILURE
  const detail = `${reason}. ${attemptLabel(discovery.consecutiveFailureCount)} ${retry}`

  if (discovery.status === "awaiting_credential") {
    return {
      label: "Credential refused",
      badgeClass: "badge-red",
      needsAttention: true,
      title: `${detail} Check the credential on this server's form.`,
    }
  }

  return { label: "Discovery failing", badgeClass: "badge-red", needsAttention: true, title: detail }
}

export function describeMcpToolInventory(
  toolCount: number | null | undefined,
  context?: { discovery?: McpServerDiscoverySummary | null; now?: Date },
): McpToolInventoryView {
  const now = context?.now ?? new Date()
  const discovery = context?.discovery ?? null
  const listedAgo = describeAgo(parseInstant(discovery?.lastSyncedAt), now)
  const nextCheck =
    discovery?.nextAttemptAt === null || discovery?.nextAttemptAt === undefined
      ? ""
      : ` The next automatic check is ${describeWait(parseInstant(discovery.nextAttemptAt), now)}.`

  if (typeof toolCount !== "number" || !Number.isFinite(toolCount) || toolCount <= 0) {
    return {
      label: "Not discovered",
      badgeClass: "badge-amber",
      discovered: false,
      title: `No tool has been listed for this server yet. The console lists tools automatically, so no action is normally needed.${nextCheck}`,
    }
  }
  const whole = Math.trunc(toolCount)
  const freshness = listedAgo === null ? "" : ` Last listed ${listedAgo}.`
  return {
    label: whole === 1 ? "1 tool" : `${whole} tools`,
    badgeClass: "badge-gray",
    discovered: true,
    title: `Tools listed for this server. Only approved and granted tools reach a client.${freshness}${nextCheck}`,
  }
}

export function describeMcpToolsColumn(input: {
  toolCount: number | null | undefined
  discovery: McpServerDiscoverySummary | null | undefined
  credentialMode: string
  now?: Date
}): readonly McpToolsColumnBadge[] {
  const inventory = describeMcpToolInventory(input.toolCount, { discovery: input.discovery, now: input.now })
  const health = describeMcpDiscoveryHealth({
    discovery: input.discovery,
    credentialMode: input.credentialMode,
    now: input.now,
  })
  if (health === null) return [asColumnBadge(inventory)]
  if (!inventory.discovered) return [inertBadge(health)]
  return [asColumnBadge(inventory), inertBadge(health)]
}

function asColumnBadge(inventory: McpToolInventoryView): McpToolsColumnBadge {
  if (!inventory.discovered) return inertBadge(inventory)
  return {
    label: inventory.label,
    badgeClass: inventory.badgeClass,
    title: `${inventory.title} ${TOOL_ACCESS_HINT}`,
    opensToolAccess: true,
  }
}

function inertBadge(badge: { label: string; badgeClass: string; title: string }): McpToolsColumnBadge {
  return {
    label: badge.label,
    badgeClass: badge.badgeClass,
    title: badge.title,
    opensToolAccess: false,
  }
}
