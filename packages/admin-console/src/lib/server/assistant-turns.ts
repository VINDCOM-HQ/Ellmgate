import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { subscribeChannel } from "#lib/server/redis-channel-hub.ts"
import { logger } from "#lib/server/server-logger.ts"

export type AssistantTurnScope = {
  readonly tenantId: string
  readonly userId: string
  readonly sessionId: string
}

export type AssistantTurn = {
  readonly turnId: string
  readonly signal: AbortSignal
  readonly release: () => Promise<void>
}

export type AssistantTurnCancellation =
  | { readonly kind: "not_found" }
  | { readonly kind: "accepted"; readonly turnId: string; readonly orphaned: boolean }

export const ASSISTANT_TURN_TTL_MS = 60_000
const TURN_REFRESH_INTERVAL_MS = 20_000
const RETRY_AFTER_SECONDS = 5
const REPLICA_ID = crypto.randomUUID()

const RELEASE_TURN_SCRIPT = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0`
const REFRESH_TURN_SCRIPT = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("PEXPIRE", KEYS[1], ARGV[2]) end return 0`

const ActiveTurnRecord = z
  .object({
    turnId: z.string().uuid(),
    replicaId: z.string().uuid(),
    startedAt: z.number().int().nonnegative(),
  })
  .strict()

const CancellationMessage = z.object({ turnId: z.string().uuid() }).strict()

export function assistantTurnKey(scope: AssistantTurnScope): string {
  return `assistant:turn:${scope.tenantId}:${scope.userId}:${scope.sessionId}`
}

function cancellationChannel(replicaId: string): string {
  return `assistant:turn-cancellations:${replicaId}`
}

function unavailable(): ApiError {
  return new ApiError(503, "The assistant is unavailable right now", "service_unavailable", {
    retryAfterSeconds: RETRY_AFTER_SECONDS,
  })
}

function sessionBusy(sessionId: string): ApiError {
  return new ApiError(409, "Another assistant turn is running in this session", "session_busy", {
    details: { sessionId },
  })
}

function parseJson<T>(schema: z.ZodType<T>, raw: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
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

async function storeRecord(key: string, record: string): Promise<boolean> {
  const client = await commandClient()
  try {
    return (await client.set(key, record, "PX", ASSISTANT_TURN_TTL_MS, "NX")) === "OK"
  } catch (error) {
    logger.warn("assistant turn claim failed", { error })
    throw unavailable()
  }
}

function keepAlive(key: string, record: string): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void getCommandClient()
      .then((client) => client?.eval(REFRESH_TURN_SCRIPT, 1, key, record, String(ASSISTANT_TURN_TTL_MS)))
      .catch((error: unknown) => logger.warn("assistant turn refresh failed", { error }))
  }, TURN_REFRESH_INTERVAL_MS)
}

async function clearRecord(key: string, record: string): Promise<boolean> {
  const client = await getCommandClient()
  if (!client) return false
  try {
    return (await client.eval(RELEASE_TURN_SCRIPT, 1, key, record)) === 1
  } catch (error) {
    logger.warn("assistant turn release failed", { error })
    return false
  }
}

export async function claimAssistantTurn(scope: AssistantTurnScope): Promise<AssistantTurn> {
  const turnId = crypto.randomUUID()
  const key = assistantTurnKey(scope)
  const record = JSON.stringify({ turnId, replicaId: REPLICA_ID, startedAt: Date.now() })
  const controller = new AbortController()
  const stopListening = await subscribeChannel(cancellationChannel(REPLICA_ID), (message) => {
    if (parseJson(CancellationMessage, message)?.turnId === turnId) controller.abort()
  })
  if (!stopListening) throw unavailable()
  const claimed = await storeRecord(key, record).catch((error: unknown) => {
    stopListening()
    throw error
  })
  if (!claimed) {
    stopListening()
    throw sessionBusy(scope.sessionId)
  }
  const refresher = keepAlive(key, record)
  let released = false
  return {
    turnId,
    signal: controller.signal,
    release: async () => {
      if (released) return
      released = true
      clearInterval(refresher)
      stopListening()
      await clearRecord(key, record)
    },
  }
}

export async function isAssistantTurnActive(scope: AssistantTurnScope): Promise<boolean> {
  const client = await commandClient()
  try {
    return (await client.get(assistantTurnKey(scope))) !== null
  } catch (error) {
    logger.warn("assistant turn lookup failed", { error })
    throw unavailable()
  }
}

export async function cancelAssistantTurn(
  scope: AssistantTurnScope,
  turnId: string,
): Promise<AssistantTurnCancellation> {
  const client = await commandClient()
  const key = assistantTurnKey(scope)
  try {
    const raw = await client.get(key)
    if (raw === null) return { kind: "not_found" }
    const record = parseJson(ActiveTurnRecord, raw)
    if (!record) {
      await clearRecord(key, raw)
      return { kind: "not_found" }
    }
    if (record.turnId !== turnId) return { kind: "not_found" }
    const receivers = await client.publish(
      cancellationChannel(record.replicaId),
      JSON.stringify({ turnId: record.turnId }),
    )
    const orphaned = receivers === 0 && (await clearRecord(key, raw))
    return { kind: "accepted", turnId: record.turnId, orphaned }
  } catch (error) {
    logger.warn("assistant turn cancellation failed", { error })
    throw unavailable()
  }
}
