export interface GatewayChatHealthCounts {
  total: number
  errors: number
  cancelled: number
  policyDenied?: number
  quotaExceeded?: number
  unknown?: number
}

export interface UsageHealthSummary {
  avgLatencyMs: number | null
  gatewayChat: GatewayChatHealthCounts
  errorRatePercent: number | null
  complete?: boolean
  source?: string
  collection?: { failedSamples: number }
  siem?: { pending: number; retentionLost: number; oldestPendingAt: string | null }
  logs?: { dropped: number; failures: number }
  export?: { configured: boolean; configurationFailures?: number; failures?: number; dropped?: number }
}

export function computeErrorRatePercent(counts: GatewayChatHealthCounts): number | null {
  if (counts.total <= 0) return null
  const failed = counts.errors
  return Math.round((failed / counts.total) * 1000) / 10
}

export function buildUsageHealthSummary(
  avgLatencyMs: number | null,
  gatewayChat: GatewayChatHealthCounts,
): UsageHealthSummary {
  return {
    avgLatencyMs,
    gatewayChat,
    errorRatePercent: computeErrorRatePercent(gatewayChat),
  }
}

export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return "—"
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatErrorRatePercent(rate: number | null | undefined): string {
  if (rate == null) return "—"
  return `${rate}%`
}
