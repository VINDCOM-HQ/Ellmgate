import { nowMs } from "@vindcom/admin-console-core/clock"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { getCommandClient } from "./redis"

const AUTH_CODE_PREFIX = "oidc:code:"
const REFRESH_PREFIX = "oidc:refresh:"
const REFRESH_USER_PREFIX = "oidc:refresh-user:"
const REFRESH_FAMILY_PREFIX = "oidc:refresh-family:"
const USED_CODE_PREFIX = "oidc:code-used:"
const USED_REFRESH_PREFIX = "oidc:refresh-used:"
export const USED_REFRESH_TTL_SECONDS = 60 * 60 * 24
export const REFRESH_REUSE_GRACE_MS = 30_000
const USED_CODE_TTL_SECONDS = 600
const AUTH_CODE_TTL_SECONDS = 60
const REFRESH_TTL_SECONDS = 60 * 60 * 24 * 30

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function generateOpaqueToken(): string {
  return base64Url(randomBytes(32))
}

export function pkceChallengeFromVerifier(verifier: string): string {
  return base64Url(createHash("sha256").update(verifier).digest())
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!verifier || !challenge) return false
  const computed = Buffer.from(pkceChallengeFromVerifier(verifier))
  const expected = Buffer.from(challenge)
  if (computed.length !== expected.length) return false
  return timingSafeEqual(computed, expected)
}

const Seconds = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const CredentialVersionField = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const FamilyField = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .optional()

const AuthCodeDataSchema = z.strictObject({
  sub: z.string().min(1).max(320),
  tid: z.string().min(1).max(64),
  groups: z.array(z.string().max(512)).max(1024),
  email: z.string().max(320).optional(),
  clientId: z.string().min(1).max(256),
  codeChallenge: z.string().min(1).max(256),
  scope: z.string().max(1024).optional(),
  authTime: Seconds.optional(),
  credentialVersion: CredentialVersionField.optional(),
  family: FamilyField,
})
export type AuthCodeData = z.infer<typeof AuthCodeDataSchema>

const RefreshDataSchema = z.strictObject({
  sub: z.string().min(1).max(320),
  tid: z.string().min(1).max(64),
  groups: z.array(z.string().max(512)).max(1024),
  email: z.string().max(320).optional(),
  clientId: z.string().min(1).max(256),
  scope: z.string().max(1024).optional(),
  authTime: Seconds.optional(),
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  credentialVersion: CredentialVersionField.optional(),
  family: FamilyField,
})
export type RefreshData = z.infer<typeof RefreshDataSchema>

function parseStored<T>(schema: z.ZodType<T>, raw: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function storeAuthCode(code: string, data: AuthCodeData): Promise<void> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for authorization code storage")
  await redis.set(`${AUTH_CODE_PREFIX}${code}`, JSON.stringify(data), "EX", AUTH_CODE_TTL_SECONDS)
}

const UsedCodeSchema = z.strictObject({
  family: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  tid: z.string().min(1).max(64),
  sub: z.string().min(1).max(320),
})
export type UsedCode = z.infer<typeof UsedCodeSchema>

function tokenDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

function usedCodeKey(code: string): string {
  return `${USED_CODE_PREFIX}${tokenDigest(code)}`
}

function usedRefreshKey(token: string): string {
  return `${USED_REFRESH_PREFIX}${tokenDigest(token)}`
}

const UsedRefreshSchema = UsedCodeSchema.extend({
  consumedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
})

export type RefreshReplay = {
  readonly kind: "within_grace" | "replayed"
  readonly used: UsedCode
}

export async function consumeAuthCode(code: string): Promise<AuthCodeData | null> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for authorization code storage")
  const raw = await redis.getdel(`${AUTH_CODE_PREFIX}${code}`)
  if (!raw) return null
  const data = parseStored(AuthCodeDataSchema, raw)
  if (data?.family) {
    const used: UsedCode = { family: data.family, tid: data.tid, sub: data.sub }
    await redis.set(usedCodeKey(code), JSON.stringify(used), "EX", USED_CODE_TTL_SECONDS)
  }
  return data
}

export async function takeReplayedCode(code: string): Promise<UsedCode | null> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for authorization code storage")
  const raw = await redis.getdel(usedCodeKey(code))
  return raw ? parseStored(UsedCodeSchema, raw) : null
}

function refreshFamilyKey(family: string): string {
  return `${REFRESH_FAMILY_PREFIX}${family}`
}

function refreshUserKey(tenantId: string, subject: string): string {
  return `${REFRESH_USER_PREFIX}${tenantId}:${subject}`
}

export async function storeRefreshToken(token: string, data: RefreshData, ttlSeconds?: number): Promise<void> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const ttl = Math.min(Math.max(Math.floor(ttlSeconds ?? REFRESH_TTL_SECONDS), 1), REFRESH_TTL_SECONDS)
  await redis.set(`${REFRESH_PREFIX}${token}`, JSON.stringify(data), "EX", ttl)
  const indexKeys = [refreshUserKey(data.tid, data.sub), ...(data.family ? [refreshFamilyKey(data.family)] : [])]
  for (const indexKey of indexKeys) {
    await redis.sadd(indexKey, token)
    if ((await redis.ttl(indexKey)) < ttl) await redis.expire(indexKey, ttl)
  }
}

export async function consumeRefreshToken(token: string): Promise<RefreshData | null> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const raw = await redis.getdel(`${REFRESH_PREFIX}${token}`)
  if (!raw) return null
  const data = parseStored(RefreshDataSchema, raw)
  if (!data) return null
  await redis.srem(refreshUserKey(data.tid, data.sub), token)
  if (data.family) {
    await redis.srem(refreshFamilyKey(data.family), token)
    const used = { family: data.family, tid: data.tid, sub: data.sub, consumedAt: nowMs() }
    await redis.set(usedRefreshKey(token), JSON.stringify(used), "EX", USED_REFRESH_TTL_SECONDS)
  }
  return data
}

export async function takeReplayedRefresh(token: string, now: number = nowMs()): Promise<RefreshReplay | null> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const key = usedRefreshKey(token)
  const raw = await redis.get(key)
  const tombstone = raw ? parseStored(UsedRefreshSchema, raw) : null
  if (!tombstone) return null
  const used: UsedCode = { family: tombstone.family, tid: tombstone.tid, sub: tombstone.sub }
  if (now - tombstone.consumedAt <= REFRESH_REUSE_GRACE_MS) return { kind: "within_grace", used }
  return (await redis.del(key)) === 1 ? { kind: "replayed", used } : null
}

export async function revokeRefreshFamily(family: string): Promise<number> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const indexKey = refreshFamilyKey(family)
  const tokens = await redis.smembers(indexKey)
  const pipeline = redis.pipeline()
  for (const token of tokens) pipeline.del(`${REFRESH_PREFIX}${token}`)
  pipeline.del(indexKey)
  const results = (await pipeline.exec()) ?? []
  return results
    .slice(0, tokens.length)
    .reduce((total, [error, deleted]) => total + (error === null && deleted === 1 ? 1 : 0), 0)
}

export async function revokeRefreshTokenForClient(token: string, clientId: string): Promise<RefreshData | null> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const raw = await redis.get(`${REFRESH_PREFIX}${token}`)
  const data = raw ? parseStored(RefreshDataSchema, raw) : null
  if (!data || data.clientId !== clientId) return null
  if (data.family) {
    await revokeRefreshFamily(data.family)
  } else {
    await redis.del(`${REFRESH_PREFIX}${token}`)
  }
  await redis.srem(refreshUserKey(data.tid, data.sub), token)
  return data
}

export async function revokeRefreshTokensForUser(tenantId: string, subject: string): Promise<number> {
  const redis = await getCommandClient()
  if (!redis) throw new Error("Redis unavailable for refresh token storage")
  const indexKey = refreshUserKey(tenantId, subject)
  const tokens = await redis.smembers(indexKey)
  if (tokens.length === 0) return 0
  const pipeline = redis.pipeline()
  for (const token of tokens) pipeline.del(`${REFRESH_PREFIX}${token}`)
  pipeline.del(indexKey)
  const results = (await pipeline.exec()) ?? []
  return results
    .slice(0, tokens.length)
    .reduce((total, [error, deleted]) => total + (error === null && deleted === 1 ? 1 : 0), 0)
}
