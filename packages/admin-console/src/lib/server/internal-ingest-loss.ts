import { ApiError } from "@vindcom/platform-core/http/api-error"
import { logger } from "#lib/server/server-logger.ts"

export type IngestLossLevel = "warn" | "error"

export function ingestLossLevel(error: unknown): IngestLossLevel {
  return error instanceof ApiError && error.status < 500 ? "warn" : "error"
}

export function reportIngestNotRecorded(message: string, stream: string, error: unknown): void {
  const status = error instanceof ApiError ? { status: error.status } : {}
  const fields = { event: "internal_ingest_not_recorded", stream, ...status, error }
  if (ingestLossLevel(error) === "warn") logger.warn(message, fields)
  else logger.error(message, fields)
}
