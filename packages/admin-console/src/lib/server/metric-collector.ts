import { db } from "#db"
import { metricSampleTable } from "#schema"
import { withTelemetrySystemDb } from "./telemetry-system-db"

const collectionHealth = {
  failedSamples: 0,
  lastFailureAt: null as string | null,
  lastSuccessAt: null as string | null,
}

export function metricCollectionHealth() {
  return { ...collectionHealth }
}

function recordCollectionFailure(count: number): void {
  collectionHealth.failedSamples += count
  collectionHealth.lastFailureAt = new Date().toISOString()
}

const ALLOWED_LABEL_KEYS = new Set(["route", "status", "model", "service", "method", "error", "department", "outcome"])

export interface MetricSampleInput {
  tenantId?: string | null
  serviceName: string
  metricName: string
  labels?: Record<string, string>
  value: number
  timestamp?: Date
  eventKey?: string
}

function sanitizeLabels(labels: Record<string, string> | undefined): Record<string, string> {
  if (!labels) return {}
  const sanitized: Record<string, string> = {}
  for (const [key, value] of Object.entries(labels)) {
    if (!ALLOWED_LABEL_KEYS.has(key)) continue
    sanitized[key] = value.slice(0, 128)
  }
  return sanitized
}

export async function recordMetricSample(input: MetricSampleInput): Promise<void> {
  await recordMetricSamples([input])
}

export async function recordMetricSamples(samples: MetricSampleInput[]): Promise<number> {
  if (samples.length === 0) return 0
  const rows = samples.map((sample) => ({
    tenantId: sample.tenantId ?? null,
    serviceName: sample.serviceName,
    metricName: sample.metricName,
    labels: sanitizeLabels(sample.labels),
    value: sample.value,
    timestamp: sample.timestamp ?? new Date(),
    eventKey: sample.eventKey,
  }))
  try {
    if (rows.some((row) => row.tenantId === null)) {
      await withTelemetrySystemDb(async () => {
        await db().insert(metricSampleTable).values(rows).onConflictDoNothing()
      })
    } else {
      await db().insert(metricSampleTable).values(rows).onConflictDoNothing()
    }
    collectionHealth.lastSuccessAt = new Date().toISOString()
    return rows.length
  } catch {
    recordCollectionFailure(rows.length)
    return 0
  }
}

export const GATEWAY_NON_ERROR_OUTCOMES: readonly string[] = ["cancelled", "policy_denied", "quota_exceeded"]

const GATEWAY_ERROR_OUTCOMES = new Set(["error"])

export function isGatewayChatErrorOutcome(outcome: string): boolean {
  return GATEWAY_ERROR_OUTCOMES.has(outcome)
}

export function buildGatewayChatMetricSamples(
  tenantId: string,
  outcome: string,
  timestamp = new Date(),
  context: { departmentId?: string; requestId?: string } = {},
): MetricSampleInput[] {
  const total: MetricSampleInput = {
    tenantId,
    serviceName: "gateway",
    metricName: "gateway_chat_total",
    value: 1,
    timestamp,
    eventKey: context.requestId,
    labels: { outcome, ...(context.departmentId ? { department: context.departmentId } : {}) },
  }
  if (!isGatewayChatErrorOutcome(outcome)) return [total]
  return [
    total,
    {
      tenantId,
      serviceName: "gateway",
      metricName: "gateway_chat_errors_total",
      value: 1,
      labels: { error: outcome, ...(context.departmentId ? { department: context.departmentId } : {}) },
      timestamp,
      eventKey: context.requestId,
    },
  ]
}

export async function recordGatewayChatMetrics(
  tenantId: string,
  outcome: string,
  timestamp = new Date(),
  context: { departmentId?: string; requestId?: string } = {},
): Promise<void> {
  await recordMetricSamples(buildGatewayChatMetricSamples(tenantId, outcome, timestamp, context))
}
