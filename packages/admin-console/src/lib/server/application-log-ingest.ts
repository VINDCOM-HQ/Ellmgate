import type {
  ObservabilityIngestEntry,
  ObservabilityLogEntry,
} from "@vindcom/platform-core/schemas/observability-log"

const MAX_TIMESTAMP_SKEW_MS = 24 * 60 * 60 * 1000

export function clampObservabilityTimestamp(raw: string): string {
  const parsed = Date.parse(raw)
  if (Number.isNaN(parsed)) return new Date().toISOString()
  const now = Date.now()
  const clamped = Math.min(Math.max(parsed, now - MAX_TIMESTAMP_SKEW_MS), now + 60_000)
  return new Date(clamped).toISOString()
}

export function normalizeAgentLogEntries(
  entries: readonly ObservabilityIngestEntry[],
  scope: { tenantId: string | undefined; userId: string | undefined },
): ObservabilityLogEntry[] {
  return entries.map((entry) => ({
    timestamp: clampObservabilityTimestamp(entry.occurredAt),
    level: entry.level,
    message: entry.message,
    service: entry.service,
    requestId: entry.requestId,
    traceId: entry.traceId,
    sessionId: entry.sessionId,
    attributes: entry.attributes,
    tenantId: scope.tenantId,
    userId: scope.userId,
  }))
}
