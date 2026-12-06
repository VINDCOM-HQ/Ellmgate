import type { McpDiscoveryStatus } from "#schema"

export interface McpServerDiscoverySummary {
  readonly status: McpDiscoveryStatus
  readonly syncError: string | null
  readonly lastSyncedAt: string | null
  readonly lastAttemptedAt: string | null
  readonly nextAttemptAt: string | null
  readonly consecutiveFailureCount: number
}

export interface McpDiscoverySummaryRow {
  readonly mcpServerId: string
  readonly discoveryStatus: McpDiscoveryStatus
  readonly syncError: string | null
  readonly lastSyncedAt: Date | null
  readonly lastAttemptedAt: Date | null
  readonly nextAttemptAt: Date | null
  readonly consecutiveFailureCount: number
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function wholeCount(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0
  return Math.trunc(value)
}

export function pendingMcpDiscoverySummary(): McpServerDiscoverySummary {
  return {
    status: "pending",
    syncError: null,
    lastSyncedAt: null,
    lastAttemptedAt: null,
    nextAttemptAt: null,
    consecutiveFailureCount: 0,
  }
}

export function summariseMcpDiscoveryRows(
  rows: readonly McpDiscoverySummaryRow[],
): Map<string, McpServerDiscoverySummary> {
  return new Map(
    rows.map((row) => [
      row.mcpServerId,
      {
        status: row.discoveryStatus,
        syncError: row.syncError ?? null,
        lastSyncedAt: isoOrNull(row.lastSyncedAt),
        lastAttemptedAt: isoOrNull(row.lastAttemptedAt),
        nextAttemptAt: isoOrNull(row.nextAttemptAt),
        consecutiveFailureCount: wholeCount(row.consecutiveFailureCount),
      },
    ]),
  )
}
