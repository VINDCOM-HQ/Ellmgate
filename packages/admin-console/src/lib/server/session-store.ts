import { nowMs } from "@vindcom/admin-console-core/clock"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { getCommandClient } from "./redis"
import { createHash, randomBytes } from "node:crypto"
import { env } from "#runtime-env"
import { z } from "zod"
import { logger } from "./server-logger"
import { idpSubjectSpace } from "./subject-space"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const SESSION_PREFIX = "session:"
const USER_SESSIONS_PREFIX = "user_sessions:"

export interface SessionData {
  id: string
  csrfToken: string
  tenantId: string
  userId: string
  email: string
  displayName: string
  groups: string[]
  directoryId: string
  idpType: string
  idpToken: string
  idpTokenExp: number
  refreshToken: string | null
  createdAt: number
  lastActivityAt: number
  idleTimeoutMs: number
  absoluteTimeoutMs: number
  createdFromIp: string
  rlsBypassUntil?: number
  credentialVersion?: number
  passwordChangeRequired?: boolean
}

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000
const MAX_SESSION_TTL_SECONDS = 24 * 60 * 60
const PROACTIVE_REFRESH_THRESHOLD_SECS = 120

const MAX_SESSIONS_PER_USER = 10

const LOCAL_SESSION_IDP_TYPE = "local"

export function trustedSessionGroups(idpType: string, groups: readonly string[]): string[] {
  return idpType === LOCAL_SESSION_IDP_TYPE ? [...groups] : ReservedGroups.withoutReserved(groups)
}

type RedisClient = NonNullable<Awaited<ReturnType<typeof getCommandClient>>>

function userSessionsKey(tenantId: string, userId: string): string {
  return `${USER_SESSIONS_PREFIX}${tenantId}:${userId}`
}

async function rewriteSession(redis: RedisClient, session: SessionData, ttlSeconds: number): Promise<void> {
  await redis.set(`${SESSION_PREFIX}${session.id}`, await serializeSession(session), "EX", ttlSeconds)
  const userKey = userSessionsKey(session.tenantId, session.userId)
  await redis.sadd(userKey, session.id)
  await redis.expire(userKey, ttlSeconds, "GT")
  await redis.expire(userKey, ttlSeconds, "NX")
}

type EpochVerdict = "current" | "revoked" | "unknown"

async function credentialEpochVerdict(session: SessionData): Promise<EpochVerdict> {
  try {
    const [{ CredentialStateStore }, { CredentialCheck }] = await Promise.all([
      import("./credential-state-store"),
      import("./credential-epoch"),
    ])
    const state = await CredentialStateStore.read(session.tenantId, session.userId, idpSubjectSpace(session.idpType))
    const origin = session.idpType === "local" ? "local" : "oidc"
    const verdict = CredentialCheck.consoleCredential(
      state,
      session.credentialVersion,
      origin,
      session.createdAt / 1000,
    )
    return verdict === "current" ? "current" : "revoked"
  } catch {
    return "unknown"
  }
}

export const SessionStore = {
  async create(params: {
    tenantId: string
    userId: string
    email: string
    displayName: string
    groups: string[]
    directoryId: string
    idpType: string
    idpToken: string
    idpTokenExp: number
    refreshToken: string | null
    idleTimeoutMs?: number
    absoluteTimeoutMs?: number
    clientIp: string
    credentialVersion?: number
    passwordChangeRequired?: boolean
  }): Promise<SessionData> {
    assertPositiveLifetime(params.idleTimeoutMs, params.absoluteTimeoutMs)
    const redis = await getCommandClient()
    if (!redis) {
      throw new Error("Redis unavailable — cannot create session")
    }

    const sessionId = generateSessionId()
    const csrfToken = generateCsrfToken()
    const now = nowMs()

    const session: SessionData = {
      id: sessionId,
      csrfToken,
      tenantId: params.tenantId,
      userId: params.userId,
      email: params.email,
      displayName: params.displayName,
      groups: trustedSessionGroups(params.idpType, params.groups),
      directoryId: params.directoryId,
      idpType: params.idpType,
      idpToken: params.idpToken,
      idpTokenExp: params.idpTokenExp,
      refreshToken: params.refreshToken,
      createdAt: now,
      lastActivityAt: now,
      idleTimeoutMs: params.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      absoluteTimeoutMs: params.absoluteTimeoutMs ?? DEFAULT_ABSOLUTE_TIMEOUT_MS,
      createdFromIp: params.clientIp,
      credentialVersion: params.credentialVersion ?? 0,
      ...(params.passwordChangeRequired ? { passwordChangeRequired: true } : {}),
    }

    const ttlSeconds = Math.min(Math.ceil(session.absoluteTimeoutMs / 1000), MAX_SESSION_TTL_SECONDS)
    await redis.set(`${SESSION_PREFIX}${sessionId}`, await serializeSession(session), "EX", ttlSeconds)

    const userKey = `${USER_SESSIONS_PREFIX}${params.tenantId}:${params.userId}`
    await redis.sadd(userKey, sessionId)
    await redis.expire(userKey, MAX_SESSION_TTL_SECONDS)

    await enforceSessionLimit(redis, userKey, MAX_SESSIONS_PER_USER)

    return session
  },

  async get(sessionId: string): Promise<SessionData | null> {
    if (!sessionId || sessionId.length < 32) return null

    const redis = await getCommandClient()
    if (!redis) return null

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return null

    const session = await deserializeSession(raw)
    if (!session) return null

    const now = nowMs()

    if (now - session.createdAt > session.absoluteTimeoutMs) {
      await SessionStore.destroy(sessionId)
      return null
    }

    if (now - session.lastActivityAt > session.idleTimeoutMs) {
      await SessionStore.destroy(sessionId)
      return null
    }

    const verdict = await credentialEpochVerdict(session)
    if (verdict === "revoked") await SessionStore.destroy(sessionId)
    if (verdict !== "current") return null

    return session
  },

  async touch(sessionId: string): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return

    const session = await deserializeSession(raw)
    if (!session) return

    const touched: SessionData = { ...session, lastActivityAt: nowMs() }

    const remainingAbsolute = touched.absoluteTimeoutMs - (nowMs() - touched.createdAt)
    const ttlSeconds = Math.min(Math.max(Math.ceil(remainingAbsolute / 1000), 60), MAX_SESSION_TTL_SECONDS)

    await rewriteSession(redis, touched, ttlSeconds)
  },

  async updateTokens(
    sessionId: string,
    idpToken: string,
    idpTokenExp: number,
    refreshToken: string | null,
  ): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return

    const session = await deserializeSession(raw)
    if (!session) return

    const updated: SessionData = {
      ...session,
      idpToken,
      idpTokenExp,
      refreshToken: refreshToken ?? session.refreshToken,
      lastActivityAt: nowMs(),
    }

    const remainingAbsolute = updated.absoluteTimeoutMs - (nowMs() - updated.createdAt)
    const ttlSeconds = Math.min(Math.max(Math.ceil(remainingAbsolute / 1000), 60), MAX_SESSION_TTL_SECONDS)

    await rewriteSession(redis, updated, ttlSeconds)
  },

  async updateTimeouts(sessionId: string, idleTimeoutMs: number, absoluteTimeoutMs: number): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return

    const session = await deserializeSession(raw)
    if (!session) return

    const updated: SessionData = { ...session, idleTimeoutMs, absoluteTimeoutMs }

    const remainingAbsolute = absoluteTimeoutMs - (nowMs() - updated.createdAt)
    const ttlSeconds = Math.min(Math.max(Math.ceil(remainingAbsolute / 1000), 60), MAX_SESSION_TTL_SECONDS)

    await rewriteSession(redis, updated, ttlSeconds)
  },

  async setRlsBypass(sessionId: string, until: number | null): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return

    const session = await deserializeSession(raw)
    if (!session) return

    const updated: SessionData = { ...session }
    if (until === null) {
      delete updated.rlsBypassUntil
    } else {
      updated.rlsBypassUntil = until
    }

    const remainingAbsolute = updated.absoluteTimeoutMs - (nowMs() - updated.createdAt)
    const ttlSeconds = Math.min(Math.max(Math.ceil(remainingAbsolute / 1000), 60), MAX_SESSION_TTL_SECONDS)

    await rewriteSession(redis, updated, ttlSeconds)
  },

  async updateTenantId(sessionId: string, tenantId: string): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (!raw) return

    const session = await deserializeSession(raw)
    if (!session) return

    const updated: SessionData = { ...session, tenantId }
    const remainingAbsolute = updated.absoluteTimeoutMs - (nowMs() - updated.createdAt)
    const ttlSeconds = Math.min(Math.max(Math.ceil(remainingAbsolute / 1000), 60), MAX_SESSION_TTL_SECONDS)

    await rewriteSession(redis, updated, ttlSeconds)
  },

  async destroy(sessionId: string): Promise<void> {
    const redis = await getCommandClient()
    if (!redis) return

    const raw = await redis.get(`${SESSION_PREFIX}${sessionId}`)
    if (raw) {
      const session = await deserializeSession(raw)
      if (session) {
        const userKey = `${USER_SESSIONS_PREFIX}${session.tenantId}:${session.userId}`
        await redis.srem(userKey, sessionId).catch(() => {})
      }
    }

    await redis.del(`${SESSION_PREFIX}${sessionId}`)
  },

  async destroyAllForUser(tenantId: string, userId: string): Promise<number> {
    return SessionStore.revokeAllForUser(tenantId, userId)
  },

  async revokeAllForUser(tenantId: string, userId: string): Promise<number> {
    const redis = await getCommandClient()
    if (!redis) throw new Error("Redis unavailable for session revocation")

    const userKey = userSessionsKey(tenantId, userId)
    const sessionIds = await redis.smembers(userKey)

    if (sessionIds.length === 0) return 0

    const pipeline = redis.pipeline()
    for (const sid of sessionIds) {
      pipeline.del(`${SESSION_PREFIX}${sid}`)
    }
    pipeline.del(userKey)
    const results = await pipeline.exec()
    if (!results || results.some(([error]) => error)) throw new Error("Session revocation pipeline failed")
    return sessionIds.length
  },

  async listForUser(tenantId: string, userId: string): Promise<SessionData[]> {
    const redis = await getCommandClient()
    if (!redis) return []

    const userKey = `${USER_SESSIONS_PREFIX}${tenantId}:${userId}`
    const sessionIds = await redis.smembers(userKey)

    if (sessionIds.length === 0) return []

    const pipeline = redis.pipeline()
    for (const sid of sessionIds) {
      pipeline.get(`${SESSION_PREFIX}${sid}`)
    }
    const results = await pipeline.exec()
    if (!results) return []

    const sessions: SessionData[] = []
    const staleIds: string[] = []

    for (let i = 0; i < results.length; i++) {
      const [err, raw] = results[i] as [Error | null, string | null]
      if (err || !raw) {
        staleIds.push(sessionIds[i]!)
        continue
      }
      const session = await deserializeSession(raw)
      if (session) {
        sessions.push(session)
      } else {
        staleIds.push(sessionIds[i]!)
      }
    }

    if (staleIds.length > 0) {
      await redis.srem(userKey, ...staleIds).catch(() => {})
    }

    return sessions
  },

  needsTokenRefresh(session: SessionData): boolean {
    const now = Math.floor(nowMs() / 1000)
    return session.idpTokenExp - now < PROACTIVE_REFRESH_THRESHOLD_SECS
  },
}

async function serializeSession(session: SessionData): Promise<string> {
  return Encryption.encrypt(JSON.stringify(session), env().ENCRYPTION_KEY)
}

const SESSION_REFUSED_LOG = "session_store.session_refused"

const SealedSessionSchema = z.object({
  id: z.string().min(32),
  csrfToken: z.string().min(1),
  tenantId: z.string(),
  userId: z.string().min(1),
  email: z.string(),
  displayName: z.string(),
  groups: z.array(z.string()),
  directoryId: z.string(),
  idpType: z.string().min(1),
  idpToken: z.string(),
  idpTokenExp: z.number(),
  refreshToken: z.string().nullable(),
  createdAt: z.number(),
  lastActivityAt: z.number(),
  idleTimeoutMs: z.number().positive(),
  absoluteTimeoutMs: z.number().positive(),
  createdFromIp: z.string(),
  rlsBypassUntil: z.number().optional(),
  credentialVersion: z.number().int().nonnegative().optional(),
  passwordChangeRequired: z.literal(true).optional(),
})

type SessionRefusalReason = "unauthenticated" | "invalid_payload"

function refuseSession(reason: SessionRefusalReason): null {
  logger.info(SESSION_REFUSED_LOG, { reason })
  return null
}

async function openSealedSession(raw: string): Promise<string | null> {
  try {
    return await Encryption.decrypt(raw, env().ENCRYPTION_KEY)
  } catch {
    return null
  }
}

function parseSessionPayload(plaintext: string): SessionData | null {
  try {
    const parsed = SealedSessionSchema.safeParse(JSON.parse(plaintext))
    if (!parsed.success) return null
    return { ...parsed.data, groups: trustedSessionGroups(parsed.data.idpType, parsed.data.groups) }
  } catch {
    return null
  }
}

async function deserializeSession(raw: string): Promise<SessionData | null> {
  const plaintext = await openSealedSession(raw)
  if (plaintext === null) return refuseSession("unauthenticated")
  return parseSessionPayload(plaintext) ?? refuseSession("invalid_payload")
}

function assertPositiveLifetime(idleTimeoutMs: number | undefined, absoluteTimeoutMs: number | undefined): void {
  const lifetimes = [idleTimeoutMs, absoluteTimeoutMs].filter((value) => value !== undefined)
  if (lifetimes.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error("Session lifetime must be positive")
  }
}

function generateSessionId(): string {
  return randomBytes(32).toString("hex")
}

function generateCsrfToken(): string {
  return randomBytes(16).toString("hex")
}

async function enforceSessionLimit(
  redis: Awaited<ReturnType<typeof getCommandClient>> & {},
  userKey: string,
  maxSessions: number,
): Promise<void> {
  const sessionIds = await redis.smembers(userKey)
  if (sessionIds.length <= maxSessions) return

  const pipeline = redis.pipeline()
  for (const sid of sessionIds) {
    pipeline.get(`${SESSION_PREFIX}${sid}`)
  }
  const results = await pipeline.exec()
  if (!results) return

  const sessionsWithId: Array<{ id: string; createdAt: number }> = []
  const staleIds: string[] = []

  for (let i = 0; i < results.length; i++) {
    const [err, raw] = results[i] as [Error | null, string | null]
    if (err || !raw) {
      staleIds.push(sessionIds[i]!)
      continue
    }
    const session = await deserializeSession(raw)
    if (session) {
      sessionsWithId.push({ id: session.id, createdAt: session.createdAt })
    } else {
      staleIds.push(sessionIds[i]!)
    }
  }

  if (staleIds.length > 0) {
    await redis.srem(userKey, ...staleIds)
  }

  sessionsWithId.sort((a, b) => a.createdAt - b.createdAt)
  const toRemove = sessionsWithId.slice(0, sessionsWithId.length - maxSessions)

  if (toRemove.length > 0) {
    const removePipeline = redis.pipeline()
    for (const s of toRemove) {
      removePipeline.del(`${SESSION_PREFIX}${s.id}`)
      removePipeline.srem(userKey, s.id)
    }
    await removePipeline.exec()
  }
}
