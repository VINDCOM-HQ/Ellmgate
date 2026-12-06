import type { GatewayRequestLogOptionalCount } from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import {
  formatGatewayOpsPresenceValue,
  gatewayOpsPresenceKind,
  gatewayOpsReadinessAvailable,
  type GatewayOpsPageAggregate,
  type GatewayOpsPresenceKind,
} from "#lib/utils/gateway-ops-display.ts"

export const GATEWAY_OPS_METRICS_STATUS_SOURCE = "request_log_aggregates" as const

export const GATEWAY_OPS_METRICS_STATUS_POSTURE = {
  durableMetricsRuntimeImplemented: false,
  providerWideMiddlewareMetricsImplemented: false,
  prometheusProductMetricsImplemented: false,
  siemExportImplemented: false,
  enterpriseObservabilityImplemented: false,
  aggregateMetricsStatusPresentationImplemented: true,
  source: GATEWAY_OPS_METRICS_STATUS_SOURCE,
  rawPayloadsIncluded: false,
  requestDrilldownIncluded: false,
} as const

export type GatewayOpsMetricFieldKey =
  | "requests"
  | "successfulRequests"
  | "failedRequests"
  | "deniedRequests"
  | "unknownOutcomeRequests"
  | "totalTokens"
  | "estimatedCostMicroCents"
  | "latencyMsAverage"
  | "latencyMsP50"
  | "latencyMsP95"
  | "failoverUsedCount"
  | "cacheHitCount"

export type GatewayOpsMetricFieldStatus = {
  key: GatewayOpsMetricFieldKey
  label: string
  presence: GatewayOpsPresenceKind
  displayValue: string
  kind: "count" | "tokens" | "cost" | "latency"
  estimated: boolean
  available: boolean
}

export type GatewayOpsMetricsStatus = {
  source: typeof GATEWAY_OPS_METRICS_STATUS_SOURCE
  posture: typeof GATEWAY_OPS_METRICS_STATUS_POSTURE
  aggregateStatus: GatewayOpsPageAggregate["status"]
  available: boolean
  fields: GatewayOpsMetricFieldStatus[]
  availableFieldCount: number
  unavailableFieldCount: number
  estimatedFieldCount: number
  readiness: {
    failoverShown: boolean
    cacheShown: boolean
  }
  notes: {
    aggregateOnly: string
    durableRuntimeOpen: string
    prometheusStub: string
    enterpriseOutOfScope: string
  }
}

const FIELD_DEFS: Array<{
  key: GatewayOpsMetricFieldKey
  label: string
  kind: "count" | "tokens" | "cost" | "latency"
  estimated: boolean
}> = [
  { key: "requests", label: "Total requests", kind: "count", estimated: false },
  { key: "successfulRequests", label: "Successful", kind: "count", estimated: false },
  { key: "failedRequests", label: "Failed", kind: "count", estimated: false },
  { key: "deniedRequests", label: "Denied", kind: "count", estimated: false },
  { key: "unknownOutcomeRequests", label: "Unknown outcomes", kind: "count", estimated: false },
  { key: "latencyMsAverage", label: "Latency avg", kind: "latency", estimated: false },
  { key: "latencyMsP50", label: "Latency p50", kind: "latency", estimated: false },
  { key: "latencyMsP95", label: "Latency p95", kind: "latency", estimated: false },
  { key: "totalTokens", label: "Total tokens", kind: "tokens", estimated: false },
  { key: "estimatedCostMicroCents", label: "Estimated cost", kind: "cost", estimated: true },
  { key: "failoverUsedCount", label: "Failover used", kind: "count", estimated: false },
  { key: "cacheHitCount", label: "Cache hits", kind: "count", estimated: false },
]

function readCount(
  summary: NonNullable<GatewayOpsPageAggregate["summary"]> | undefined,
  key: GatewayOpsMetricFieldKey,
): GatewayRequestLogOptionalCount | undefined {
  if (!summary) return undefined
  return summary[key]
}

export function buildGatewayOpsMetricsStatus(
  aggregate: Pick<GatewayOpsPageAggregate, "status" | "summary">,
): GatewayOpsMetricsStatus {
  const summary = aggregate.summary
  const available = (aggregate.status === "ok" || aggregate.status === "partial") && summary !== undefined

  const fields: GatewayOpsMetricFieldStatus[] = FIELD_DEFS.map((def) => {
    const count = available ? readCount(summary, def.key) : undefined
    const presence = gatewayOpsPresenceKind(count)
    return {
      key: def.key,
      label: def.label,
      presence,
      displayValue: formatGatewayOpsPresenceValue(count, { kind: def.kind }),
      kind: def.kind,
      estimated: def.estimated,
      available: presence === "present" || presence === "zero",
    }
  })

  const availableFieldCount = fields.filter((field) => field.available).length
  const unavailableFieldCount = fields.filter((field) => !field.available).length
  const estimatedFieldCount = fields.filter((field) => field.estimated).length

  return {
    source: GATEWAY_OPS_METRICS_STATUS_SOURCE,
    posture: GATEWAY_OPS_METRICS_STATUS_POSTURE,
    aggregateStatus: aggregate.status,
    available,
    fields,
    availableFieldCount,
    unavailableFieldCount,
    estimatedFieldCount,
    readiness: {
      failoverShown: available && gatewayOpsReadinessAvailable(summary?.failoverUsedCount),
      cacheShown: available && gatewayOpsReadinessAvailable(summary?.cacheHitCount),
    },
    notes: {
      aggregateOnly:
        "These metrics are retention-capped request-log aggregates only — not a durable metrics runtime product.",
      durableRuntimeOpen:
        "Durable/non-request-log metrics runtime, Prometheus product series, and provider-wide middleware metrics remain open.",
      prometheusStub: "Gateway /metrics is an empty Prometheus stub and is not used as CE Ops metrics evidence.",
      enterpriseOutOfScope: "SIEM/export, alerts engines, and Enterprise observability remain out of CE scope.",
    },
  }
}

export function assertGatewayOpsMetricsStatusNoLeak(status: GatewayOpsMetricsStatus): void {
  const text = JSON.stringify(status)
  const forbidden = [
    '"prompt"',
    '"completion"',
    '"requestBody"',
    '"responseBody"',
    '"toolArgs"',
    '"providerSecret"',
    '"fullIntegrationKey"',
    '"sessionToken"',
    "Bearer ",
    "__session=",
    "__Host-session=",
    "sk-proj-",
    "igk_Live",
    '"metadata"',
    '"payload"',
  ]
  for (const item of forbidden) {
    if (text.includes(item)) {
      throw new Error(`metrics status leak: ${item}`)
    }
  }
  if (status.posture.rawPayloadsIncluded) {
    throw new Error("raw payloads must not be included")
  }
  if (status.posture.requestDrilldownIncluded) {
    throw new Error("request drilldown must not be included")
  }
  if (status.posture.durableMetricsRuntimeImplemented) {
    throw new Error("durable metrics runtime is not supported")
  }
}
