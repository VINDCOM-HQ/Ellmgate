import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export const OBSERVABILITY_LOG_LIMITS = {
  maxEntries: 100,
  maxBatchBytes: 524_288,
  maxTimestampBytes: 64,
  maxMessageBytes: 8192,
  maxServiceBytes: 128,
  maxRequestIdBytes: 128,
  maxTraceIdBytes: 64,
  maxSessionIdBytes: 255,
  maxAttributes: 32,
  maxAttributeKeyBytes: 128,
  maxAttributeStringBytes: 2048,
  maxAttributeBytes: 16_384,
} as const

export const OBSERVABILITY_LOG_LEVELS = ["debug", "info", "warn", "error"] as const
export const OBSERVABILITY_SERVICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
export const OBSERVABILITY_ATTRIBUTE_KEY_PATTERN = /^[a-z][A-Za-z0-9]*$/

const encoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).length
}

function boundedText(maxBytes: number) {
  return z.string().refine((value) => utf8ByteLength(value) <= maxBytes, {
    message: `must be at most ${maxBytes} bytes`,
  })
}

export const ObservabilityLogLevelSchema = z.enum(OBSERVABILITY_LOG_LEVELS)

export const ObservabilityIngestAttributeValueSchema = z.union([
  boundedText(OBSERVABILITY_LOG_LIMITS.maxAttributeStringBytes),
  z.number().finite(),
  z.boolean(),
])

export const ObservabilityIngestAttributesSchema = z
  .record(
    boundedText(OBSERVABILITY_LOG_LIMITS.maxAttributeKeyBytes).min(1).regex(OBSERVABILITY_ATTRIBUTE_KEY_PATTERN),
    ObservabilityIngestAttributeValueSchema,
  )
  .refine((attributes) => Object.keys(attributes).length <= OBSERVABILITY_LOG_LIMITS.maxAttributes, {
    message: `attributes must contain at most ${OBSERVABILITY_LOG_LIMITS.maxAttributes} keys`,
  })
  .refine((attributes) => utf8ByteLength(JSON.stringify(attributes)) <= OBSERVABILITY_LOG_LIMITS.maxAttributeBytes, {
    message: `attributes must serialise to at most ${OBSERVABILITY_LOG_LIMITS.maxAttributeBytes} bytes`,
  })

export const ObservabilityIngestEntrySchema = z
  .object({
    occurredAt: HouseTimestamp.Schema.refine(
      (value) => utf8ByteLength(value) <= OBSERVABILITY_LOG_LIMITS.maxTimestampBytes,
      { message: `must be at most ${OBSERVABILITY_LOG_LIMITS.maxTimestampBytes} bytes` },
    ),
    level: ObservabilityLogLevelSchema,
    message: boundedText(OBSERVABILITY_LOG_LIMITS.maxMessageBytes).min(1),
    service: boundedText(OBSERVABILITY_LOG_LIMITS.maxServiceBytes).regex(OBSERVABILITY_SERVICE_PATTERN),
    requestId: boundedText(OBSERVABILITY_LOG_LIMITS.maxRequestIdBytes).optional(),
    traceId: boundedText(OBSERVABILITY_LOG_LIMITS.maxTraceIdBytes).optional(),
    sessionId: boundedText(OBSERVABILITY_LOG_LIMITS.maxSessionIdBytes).optional(),
    attributes: ObservabilityIngestAttributesSchema.optional(),
  })
  .strict()

export const ObservabilityIngestBatchSchema = z
  .object({
    entries: z.array(ObservabilityIngestEntrySchema).min(1).max(OBSERVABILITY_LOG_LIMITS.maxEntries),
  })
  .strict()

export const ObservabilityIngestAcceptedSchema = z
  .object({ data: z.object({ accepted: z.number().int().nonnegative() }).strict() })
  .strict()

export const ObservabilityLogEntrySchema = ObservabilityIngestEntrySchema.omit({ occurredAt: true }).extend({
  timestamp: z.string(),
  tenantId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
})

export type ObservabilityIngestEntry = z.infer<typeof ObservabilityIngestEntrySchema>
export type ObservabilityIngestBatch = z.infer<typeof ObservabilityIngestBatchSchema>
export type ObservabilityLogEntry = z.infer<typeof ObservabilityLogEntrySchema>
