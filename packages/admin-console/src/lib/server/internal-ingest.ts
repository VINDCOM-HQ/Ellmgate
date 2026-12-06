import { z } from "zod"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { parseBoundedJson, readBoundedBytes } from "#lib/server/bounded-json.ts"
import {
  fingerprint,
  readIdempotencyKey,
  replayOnce,
  type StoredReply,
} from "#lib/server/operational-log-idempotency.ts"
import { internalData } from "#lib/server/internal-reply.ts"

export const INTERNAL_INGEST_MAX_BYTES = 1_048_576

export type InternalIngest<T> = {
  readonly body: T
  readonly idempotencyKey: string
  readonly fingerprint: string
}

const StoredReplySchema = z.json().refine((value) => value !== null)

export async function readInternalIngest<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes: number = INTERNAL_INGEST_MAX_BYTES,
): Promise<InternalIngest<T>> {
  const idempotencyKey = readIdempotencyKey(request)
  const bytes = await readBoundedBytes(request, maxBytes)
  const body = parseBoundedJson(bytes, schema)
  return { body, idempotencyKey, fingerprint: await fingerprint(bytes) }
}

export async function answerInternalIngest<T>(
  routeId: string,
  ingest: InternalIngest<T>,
  store: (body: T) => Promise<StoredReply>,
): Promise<Response> {
  const route = ConsoleGatewayContract.route(routeId)
  if (!route.idempotencyKey) throw new Error(`internal route ${routeId} does not honour an Idempotency-Key`)
  const outcome = await replayOnce(routeId, ingest.idempotencyKey, ingest.fingerprint, StoredReplySchema, () =>
    store(ingest.body),
  )
  return internalData(routeId, outcome.reply, outcome.replayed ? 200 : undefined)
}
