import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"

export const ASSISTANT_IDEMPOTENCY_TTL_SECONDS = 600
const IN_PROGRESS_RETRY_AFTER_SECONDS = 1
const UNAVAILABLE_RETRY_AFTER_SECONDS = 5

export type AssistantCaller = { readonly tenantId: string; readonly userId: string }

export type AcceptedOnce<T> = { readonly result: T; readonly replayed: boolean }

const StoredRecord = z.strictObject({ fingerprint: z.string().min(1), result: z.unknown().nullable() })

export function assistantIdempotencyKey(caller: AssistantCaller, key: string): string {
  return `assistant:idem:${caller.tenantId}:${caller.userId}:${key}`
}

export async function requestFingerprint(parts: readonly string[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Buffer.from(digest).toString("base64url")
}

function unavailable(): ApiError {
  return new ApiError(503, "The assistant is unavailable right now", "service_unavailable", {
    retryAfterSeconds: UNAVAILABLE_RETRY_AFTER_SECONDS,
  })
}

function parseStored(raw: string | null): z.infer<typeof StoredRecord> | null {
  if (raw === null) return null
  try {
    const parsed = StoredRecord.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

async function commandClient() {
  const client = await getCommandClient()
  if (!client) throw unavailable()
  return client
}

function replayOf<T>(stored: z.infer<typeof StoredRecord>, fingerprint: string, schema: z.ZodType<T>): T {
  if (stored.fingerprint !== fingerprint) {
    throw new ApiError(409, "This Idempotency-Key was already used for a different request", "idempotency_key_reused")
  }
  const result = schema.safeParse(stored.result)
  if (stored.result === null || !result.success) {
    throw new ApiError(
      409,
      "A request with this Idempotency-Key is still being accepted",
      "idempotency_key_in_progress",
      {
        retryAfterSeconds: IN_PROGRESS_RETRY_AFTER_SECONDS,
      },
    )
  }
  return result.data
}

export async function acceptOnce<T>(
  caller: AssistantCaller,
  idempotencyKey: string,
  fingerprint: string,
  schema: z.ZodType<T>,
  accept: () => Promise<T>,
): Promise<AcceptedOnce<T>> {
  const client = await commandClient()
  const key = assistantIdempotencyKey(caller, idempotencyKey)
  const pending = JSON.stringify({ fingerprint, result: null })
  const reserved = await client
    .set(key, pending, "EX", ASSISTANT_IDEMPOTENCY_TTL_SECONDS, "NX")
    .catch((error: unknown) => {
      logger.warn("assistant idempotency reservation failed", { error })
      throw unavailable()
    })
  if (reserved !== "OK") {
    const stored = parseStored(await client.get(key).catch(() => null)) ?? { fingerprint, result: null }
    return { result: replayOf(stored, fingerprint, schema), replayed: true }
  }
  try {
    const result = await accept()
    await client
      .set(key, JSON.stringify({ fingerprint, result }), "EX", ASSISTANT_IDEMPOTENCY_TTL_SECONDS, "XX")
      .catch((error: unknown) => logger.warn("assistant idempotency record failed", { error }))
    return { result, replayed: false }
  } catch (error) {
    await client.del(key).catch(() => 0)
    throw error
  }
}
