import {
  OBSERVABILITY_LOG_LIMITS,
  ObservabilityIngestBatchSchema,
  type ObservabilityIngestBatch,
} from "@vindcom/platform-core/schemas/observability-log"
import { handleError } from "#lib/server/api-utils.ts"
import { parseBoundedJson, readBoundedBytes } from "./bounded-json"
import { fingerprint, ingestOnce, readIdempotencyKey } from "./operational-log-idempotency"

export const MAX_LOG_BATCH_BYTES = OBSERVABILITY_LOG_LIMITS.maxBatchBytes

const NO_STORE = { "Cache-Control": "no-store" }

export type LogBatchRequest = {
  readonly batch: ObservabilityIngestBatch
  readonly idempotencyKey: string
  readonly fingerprint: string
}

export async function readLogBatch(request: Request): Promise<LogBatchRequest> {
  const idempotencyKey = readIdempotencyKey(request)
  const bytes = await readBoundedBytes(request, MAX_LOG_BATCH_BYTES)
  const batch = parseBoundedJson(bytes, ObservabilityIngestBatchSchema)
  return { batch, idempotencyKey, fingerprint: await fingerprint(bytes) }
}

export function acceptedResponse(accepted: number, replayed = false): Response {
  return Response.json({ data: { accepted } }, { status: replayed ? 200 : 202, headers: NO_STORE })
}

export async function ingestLogBatch(
  scope: string,
  request: LogBatchRequest,
  ingest: (batch: ObservabilityIngestBatch) => Promise<number>,
): Promise<Response> {
  const outcome = await ingestOnce(scope, request.idempotencyKey, request.fingerprint, () => ingest(request.batch))
  return acceptedResponse(outcome.accepted, outcome.replayed)
}

export function logIngestErrorResponse(error: unknown): Response {
  const response = handleError(error)
  const headers = new Headers(response.headers)
  headers.set("Cache-Control", "no-store")
  return new Response(response.body, { status: response.status, headers })
}
