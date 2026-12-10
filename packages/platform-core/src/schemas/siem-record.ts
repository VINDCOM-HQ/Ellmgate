import { z } from "zod"
import { HouseTimestamp } from "./house-timestamp"

export const SIEM_RECORD_VERSION = 1
export const SIEM_RECORD_TRUNCATION_BYTES = 64 * 1024
export const SIEM_NDJSON_CONTENT_TYPE = "application/x-ndjson"

const Timestamp = HouseTimestamp.Schema
const JsonObject = z.record(z.string(), z.unknown())

const RecordBase = {
  version: z.literal(SIEM_RECORD_VERSION),
  id: z.string().uuid(),
  occurredAt: Timestamp,
}

export const SiemConsoleChangeV1 = z.strictObject({
  before: JsonObject.nullable(),
  after: JsonObject.nullable(),
  complete: z.boolean(),
  valuesDigest: z.string().regex(/^[0-9a-f]{64}$/),
})

export const SiemAuditEventV1 = z.strictObject({
  actorId: z.string().uuid(),
  actorEmail: z.string().nullable(),
  action: z.string().min(1),
  resource: z.string().min(1),
  resourceId: z.string().uuid().nullable(),
  details: JsonObject.nullable(),
  ipAddress: z.string().nullable(),
  chainSeq: z.number().int().nullable(),
  prevHash: z.string().nullable(),
  rowHash: z.string().nullable(),
  signature: z.string().nullable(),
  signedAt: z.string().nullable(),
  consoleChange: SiemConsoleChangeV1.optional(),
})

export const SiemApplicationLogEventV1 = z.strictObject({
  serviceName: z.string().min(1),
  level: z.string().min(1),
  message: z.string(),
  requestId: z.string().nullable(),
  traceId: z.string().nullable(),
  sessionId: z.string().nullable(),
  userId: z.string().uuid().nullable(),
  attributes: JsonObject,
  receivedAt: Timestamp,
})

export const SiemSourceType = z.enum(["audit", "application_log"])

export const SiemAuditRecordV1 = z.strictObject({
  ...RecordBase,
  type: z.literal("audit"),
  audit: SiemAuditEventV1,
})

export const SiemApplicationLogRecordV1 = z.strictObject({
  ...RecordBase,
  type: z.literal("application_log"),
  log: SiemApplicationLogEventV1,
})

export const SiemTruncatedRecordV1 = z.strictObject({
  ...RecordBase,
  type: z.literal("truncated"),
  sourceType: SiemSourceType,
  originalBytes: z.number().int().positive(),
})

export const SiemRecordV1 = z.discriminatedUnion("type", [
  SiemAuditRecordV1,
  SiemApplicationLogRecordV1,
  SiemTruncatedRecordV1,
])

export type SiemAuditRecordV1 = z.infer<typeof SiemAuditRecordV1>
export type SiemConsoleChangeV1 = z.infer<typeof SiemConsoleChangeV1>
export type SiemApplicationLogRecordV1 = z.infer<typeof SiemApplicationLogRecordV1>
export type SiemTruncatedRecordV1 = z.infer<typeof SiemTruncatedRecordV1>
export type SiemRecordV1 = z.infer<typeof SiemRecordV1>
export type SiemSourceType = z.infer<typeof SiemSourceType>

export type SiemAuditSource = {
  readonly id: string
  readonly actorId: string
  readonly actorEmail: string | null
  readonly action: string
  readonly resource: string
  readonly resourceId: string | null
  readonly details: Record<string, unknown> | null
  readonly ipAddress: string | null
  readonly createdAt: Date
  readonly chainSeq: number | null
  readonly prevHash: string | null
  readonly rowHash: string | null
  readonly signature: string | null
  readonly signedAt: string | null
}

export type SiemApplicationLogSource = {
  readonly id: string
  readonly serviceName: string
  readonly level: string
  readonly message: string
  readonly requestId: string | null
  readonly traceId: string | null
  readonly sessionId: string | null
  readonly userId: string | null
  readonly attributes: Record<string, unknown>
  readonly timestamp: Date
  readonly createdAt: Date
}

export function siemAuditRecord(row: SiemAuditSource, consoleChange?: SiemConsoleChangeV1): SiemAuditRecordV1 {
  return {
    version: SIEM_RECORD_VERSION,
    type: "audit",
    id: row.id,
    occurredAt: row.createdAt.toISOString(),
    audit: {
      actorId: row.actorId,
      actorEmail: row.actorEmail,
      action: row.action,
      resource: row.resource,
      resourceId: row.resourceId,
      details: row.details,
      ipAddress: row.ipAddress,
      chainSeq: row.chainSeq,
      prevHash: row.prevHash,
      rowHash: row.rowHash,
      signature: row.signature,
      signedAt: row.signedAt,
      ...(consoleChange ? { consoleChange } : {}),
    },
  }
}

export function siemApplicationLogRecord(row: SiemApplicationLogSource): SiemApplicationLogRecordV1 {
  return {
    version: SIEM_RECORD_VERSION,
    type: "application_log",
    id: row.id,
    occurredAt: row.timestamp.toISOString(),
    log: {
      serviceName: row.serviceName,
      level: row.level,
      message: row.message,
      requestId: row.requestId,
      traceId: row.traceId,
      sessionId: row.sessionId,
      userId: row.userId,
      attributes: row.attributes,
      receivedAt: row.createdAt.toISOString(),
    },
  }
}

export function encodeSiemRecordLine(record: SiemRecordV1): string {
  return `${JSON.stringify(record)}\n`
}

export function siemLineBytes(line: string): number {
  return new TextEncoder().encode(line).length
}

function truncatedRecord(record: SiemAuditRecordV1 | SiemApplicationLogRecordV1, originalBytes: number) {
  return {
    version: SIEM_RECORD_VERSION,
    type: "truncated",
    id: record.id,
    occurredAt: record.occurredAt,
    sourceType: record.type,
    originalBytes,
  } satisfies SiemTruncatedRecordV1
}

function withoutChangeValues(record: SiemAuditRecordV1 | SiemApplicationLogRecordV1): SiemAuditRecordV1 | null {
  if (record.type !== "audit" || !record.audit.consoleChange) return null
  const { valuesDigest } = record.audit.consoleChange
  return { ...record, audit: { ...record.audit, consoleChange: { before: null, after: null, complete: false, valuesDigest } } }
}

export function siemRecordLine(record: SiemAuditRecordV1 | SiemApplicationLogRecordV1): string {
  const line = encodeSiemRecordLine(record)
  const bytes = siemLineBytes(line)
  if (bytes <= SIEM_RECORD_TRUNCATION_BYTES) return line
  const reduced = withoutChangeValues(record)
  return reduced ? siemRecordLine(reduced) : encodeSiemRecordLine(truncatedRecord(record, bytes))
}

export async function siemBatchId(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `siem_${hex.slice(0, 32)}`
}
