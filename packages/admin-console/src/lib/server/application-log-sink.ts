import type { StructuredLogEntry } from "@ellmgate-ai/util/structured-logger"
import type { ObservabilityLogEntry } from "@vindcom/platform-core/schemas/observability-log"
import { insertApplicationLogs } from "./application-log"
import { TelemetryBuffer } from "./telemetry-buffer"
import { redactLogEntry } from "./observability-redaction"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const buffer = new TelemetryBuffer<ObservabilityLogEntry>(insertApplicationLogs)

export function applicationLogHealth() {
  return buffer.health()
}
export async function flushApplicationLogs() {
  await buffer.flush()
}
export async function drainApplicationLogs() {
  return buffer.drain()
}

function toObservabilityEntry(entry: StructuredLogEntry): ObservabilityLogEntry {
  const { timestamp, level, message, service, requestId, traceId, sessionId, tenantId, userId, ...rest } = entry
  return {
    timestamp,
    level,
    message,
    service,
    requestId: typeof requestId === "string" ? requestId : undefined,
    traceId: typeof traceId === "string" ? traceId : undefined,
    sessionId: typeof sessionId === "string" ? sessionId : undefined,
    tenantId: typeof tenantId === "string" && UUID_PATTERN.test(tenantId) ? tenantId : undefined,
    attributes: typeof userId === "string" ? { ...rest, subject: userId } : rest,
  }
}

export function enqueueApplicationLog(entry: StructuredLogEntry): void {
  buffer.enqueue(redactLogEntry(toObservabilityEntry(entry)))
}
