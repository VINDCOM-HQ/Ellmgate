import type Redis from "ioredis"
import { z } from "zod"
import { IDEMPOTENCY_KEY_PATTERN } from "@vindcom/platform-core/schemas/observability-log"
import { ApiError } from "#lib/server/api-utils.ts"
import { getCommandClient } from "#lib/server/redis.ts"

export const LOG_INGEST_DEDUPE_TTL_SECONDS = 600
export const IN_PROGRESS_RETRY_AFTER_SECONDS = 1
const KEY_PREFIX = "oplog:idem:"

const DedupeRecordSchema = z.object({
  fingerprint: z.string().min(1),
  reply: z.json().nullable(),
})
export type DedupeRecord = z.infer<typeof DedupeRecordSchema>

export interface DedupeStore {
  reserve(key: string, fingerprint: string, ttlSeconds: number): Promise<DedupeRecord | null>
  complete(key: string, record: DedupeRecord, ttlSeconds: number): Promise<void>
  release(key: string): Promise<void>
}

function parseRecord(raw: string | null): DedupeRecord | null {
  if (raw === null) return null
  try {
    const parsed = DedupeRecordSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function createRedisDedupeStore(redis: Redis): DedupeStore {
  return {
    async reserve(key, fingerprint, ttlSeconds) {
      const pending = JSON.stringify({ fingerprint, reply: null })
      const reserved = await redis.set(KEY_PREFIX + key, pending, "EX", ttlSeconds, "NX")
      if (reserved === "OK") return null
      return parseRecord(await redis.get(KEY_PREFIX + key)) ?? { fingerprint, reply: null }
    },
    async complete(key, record, ttlSeconds) {
      await redis.set(KEY_PREFIX + key, JSON.stringify(record), "EX", ttlSeconds, "XX")
    },
    async release(key) {
      await redis.del(KEY_PREFIX + key)
    },
  }
}

export function createMemoryDedupeStore(now: () => number = Date.now): DedupeStore {
  const entries = new Map<string, { record: DedupeRecord; expiresAt: number }>()
  const live = (key: string): DedupeRecord | null => {
    const entry = entries.get(key)
    if (!entry) return null
    if (entry.expiresAt > now()) return entry.record
    entries.delete(key)
    return null
  }
  return {
    async reserve(key, fingerprint, ttlSeconds) {
      const existing = live(key)
      if (existing) return existing
      entries.set(key, { record: { fingerprint, reply: null }, expiresAt: now() + ttlSeconds * 1000 })
      return null
    },
    async complete(key, record, ttlSeconds) {
      if (!live(key)) return
      entries.set(key, { record, expiresAt: now() + ttlSeconds * 1000 })
    },
    async release(key) {
      entries.delete(key)
    },
  }
}

const state: { store: DedupeStore; upgraded: boolean } = { store: createMemoryDedupeStore(), upgraded: false }

async function dedupeStore(): Promise<DedupeStore> {
  if (state.upgraded) return state.store
  state.upgraded = true
  try {
    const client = await getCommandClient()
    if (client) state.store = createRedisDedupeStore(client)
  } catch {
    state.upgraded = false
  }
  return state.store
}

export function useDedupeStore(store: DedupeStore): void {
  state.store = store
  state.upgraded = true
}

export function readIdempotencyKey(request: Request): string {
  const raw = request.headers.get("idempotency-key")
  if (raw === null) throw new ApiError(400, "An Idempotency-Key header is required", "idempotency_key_required")
  if (!IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new ApiError(400, "The Idempotency-Key header is not valid", "invalid_idempotency_key")
  }
  return raw
}

export async function fingerprint(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Buffer.from(digest).toString("base64url")
}

export type ReplayOutcome<T> = { readonly reply: T; readonly replayed: boolean }

export type StoredReply = z.infer<typeof DedupeRecordSchema>["reply"] & {}

export async function replayOnce<T extends StoredReply>(
  scope: string,
  idempotencyKey: string,
  bodyFingerprint: string,
  replySchema: z.ZodType<T>,
  run: () => Promise<T>,
): Promise<ReplayOutcome<T>> {
  const store = await dedupeStore()
  const key = `${scope}:${idempotencyKey}`
  const existing = await store.reserve(key, bodyFingerprint, LOG_INGEST_DEDUPE_TTL_SECONDS)
  if (existing) {
    if (existing.fingerprint !== bodyFingerprint) {
      throw new ApiError(409, "This Idempotency-Key was already used for a different request", "idempotency_key_reused")
    }
    if (existing.reply === null) {
      throw new ApiError(
        409,
        "A request with this Idempotency-Key is still being processed",
        "idempotency_key_in_progress",
        {
          retryAfterSeconds: IN_PROGRESS_RETRY_AFTER_SECONDS,
        },
      )
    }
    return { reply: replySchema.parse(existing.reply), replayed: true }
  }
  try {
    const reply = await run()
    await store.complete(key, { fingerprint: bodyFingerprint, reply }, LOG_INGEST_DEDUPE_TTL_SECONDS)
    return { reply, replayed: false }
  } catch (error) {
    await store.release(key)
    throw error
  }
}

export type IngestOutcome = { readonly accepted: number; readonly replayed: boolean }

const AcceptedReply = z.strictObject({ accepted: z.number().int().nonnegative() })

export async function ingestOnce(
  scope: string,
  idempotencyKey: string,
  bodyFingerprint: string,
  ingest: () => Promise<number>,
): Promise<IngestOutcome> {
  const outcome = await replayOnce(scope, idempotencyKey, bodyFingerprint, AcceptedReply, async () => ({
    accepted: await ingest(),
  }))
  return { accepted: outcome.reply.accepted, replayed: outcome.replayed }
}
