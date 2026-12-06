import type { ObservabilityLogEntry } from "@vindcom/platform-core/schemas/observability-log"
import { redactLogEntry } from "./observability-redaction"

const MAX_MESSAGE_CHARS = 8192

export interface ApplicationLogInsertRow {
  tenantId: string | null
  serviceName: string
  level: string
  message: string
  requestId: string | null
  traceId: string | null
  sessionId: string | null
  userId: string | null
  attributes: Record<string, unknown>
  timestamp: Date
}

export function mapLogEntryToRow(entry: ObservabilityLogEntry): ApplicationLogInsertRow {
  const redacted = redactLogEntry(entry)
  return {
    tenantId: redacted.tenantId ?? null,
    serviceName: redacted.service,
    level: redacted.level,
    message: redacted.message.slice(0, MAX_MESSAGE_CHARS),
    requestId: redacted.requestId ?? null,
    traceId: redacted.traceId ?? null,
    sessionId: redacted.sessionId ?? null,
    userId: redacted.userId ?? null,
    attributes: redacted.attributes ?? {},
    timestamp: new Date(redacted.timestamp),
  }
}
