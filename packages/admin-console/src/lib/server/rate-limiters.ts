import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { getCommandClient } from "#lib/server/redis.ts"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"
import { logger } from "#lib/server/server-logger.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"

export const SETUP_ATTEMPTS_PER_WINDOW = 10
const SETUP_ATTEMPT_WINDOW_MS = 15 * 60_000

function setupAttemptLimit(): RateLimiter.RateLimitConfig {
  return {
    maxTokens: SETUP_ATTEMPTS_PER_WINDOW,
    refillRate: SETUP_ATTEMPTS_PER_WINDOW,
    refillInterval: SETUP_ATTEMPT_WINDOW_MS,
  }
}

let apiLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.api)
let bootstrapLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.bootstrap)
let authLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.auth)
let oauthProxyLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.oauthProxy)
let heartbeatLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.heartbeat)
let configPollLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.configPoll)
let gatewayLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.gateway)
let passwordGrantLimiter: RateLimiter.Limiter = RateLimiter.create(RateLimiter.DEFAULTS.auth)
let setupLimiter: RateLimiter.Limiter = RateLimiter.create(setupAttemptLimit())
let limitersUpgraded = false

export const ADDRESS_MULTIPLIER = 10

const CLASS_LIMITS: Readonly<Record<string, RateLimiter.RateLimitConfig>> = {
  hb: RateLimiter.DEFAULTS.heartbeat,
  bs: RateLimiter.DEFAULTS.bootstrap,
  cp: RateLimiter.DEFAULTS.configPoll,
  oa: RateLimiter.DEFAULTS.oauthProxy,
  au: RateLimiter.DEFAULTS.auth,
  gw: RateLimiter.DEFAULTS.gateway,
  api: RateLimiter.DEFAULTS.api,
}

function perAddress(config: RateLimiter.RateLimitConfig): RateLimiter.RateLimitConfig {
  return {
    ...config,
    maxTokens: config.maxTokens * ADDRESS_MULTIPLIER,
    refillRate: config.refillRate * ADDRESS_MULTIPLIER,
  }
}

function addressLimitersWith(
  build: (config: RateLimiter.RateLimitConfig) => RateLimiter.Limiter,
): Readonly<Record<string, RateLimiter.Limiter>> {
  return Object.fromEntries(Object.entries(CLASS_LIMITS).map(([name, config]) => [name, build(perAddress(config))]))
}

let addressLimiters = addressLimitersWith((config) => RateLimiter.create(config))

export async function upgradeLimitersToRedis(): Promise<void> {
  if (limitersUpgraded) return
  limitersUpgraded = true
  try {
    const client = await getCommandClient()
    if (!client) return
    const store = createRedisStore(client)
    apiLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.api, store)
    bootstrapLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.bootstrap, store)
    authLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.auth, store)
    oauthProxyLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.oauthProxy, store)
    heartbeatLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.heartbeat, store)
    configPollLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.configPoll, store)
    gatewayLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.gateway, store)
    passwordGrantLimiter = RateLimiter.createDistributed(RateLimiter.DEFAULTS.auth, store)
    setupLimiter = RateLimiter.createDistributed(setupAttemptLimit(), store)
    addressLimiters = addressLimitersWith((config) => RateLimiter.createDistributed(config, store))
    logger.info("rate limiter upgraded to Redis-backed distributed rate limiting")
  } catch (err) {
    limitersUpgraded = false
    logger.error("rate limiter Redis upgrade failed, using in-memory", {
      error: err,
    })
  }
}

export function cleanupLimiters(): void {
  apiLimiter.cleanup()
  bootstrapLimiter.cleanup()
  authLimiter.cleanup()
  oauthProxyLimiter.cleanup()
  heartbeatLimiter.cleanup()
  configPollLimiter.cleanup()
  gatewayLimiter.cleanup()
  passwordGrantLimiter.cleanup()
  setupLimiter.cleanup()
  for (const limiter of Object.values(addressLimiters)) limiter.cleanup()
}

type Limiter = RateLimiter.Limiter

export interface LimiterSelection {
  limiter: Limiter
  name: string
}

const OAUTH_TOKEN_PATHS: ReadonlySet<string> = new Set([
  "/api/oidc/token",
  "/api/oidc/webui/token",
  "/api/oidc/revoke",
])

export function selectRateLimiter(pathname: string): LimiterSelection {
  if (pathname.includes("/heartbeat")) return { limiter: heartbeatLimiter, name: "hb" }
  if (pathname === "/api/v1/device/bootstrap") return { limiter: bootstrapLimiter, name: "bs" }
  if (pathname === "/api/v1/device/config") return { limiter: configPollLimiter, name: "cp" }
  if (BrowserSessionPaths.isSignInFamily(pathname) || pathname === AuthorizationChallenge.PATH) {
    return { limiter: authLimiter, name: "au" }
  }
  if (pathname.startsWith("/internal/v1/gateway/")) return { limiter: gatewayLimiter, name: "gw" }
  if (OAUTH_TOKEN_PATHS.has(pathname)) return { limiter: oauthProxyLimiter, name: "oa" }
  return { limiter: apiLimiter, name: "api" }
}

export function selectAddressLimiter(name: string): Limiter {
  return addressLimiters[name] ?? addressLimiters.api ?? apiLimiter
}

export function addressRateLimitKey(name: string, clientIp: string): string {
  return `${name}:ip:${clientIp}`
}

export async function consumePasswordGrantAttempt(input: { ip: string; username: string }): Promise<boolean> {
  const ipOk = await passwordGrantLimiter.consume(`pwg:ip:${input.ip}`)
  const userOk = await passwordGrantLimiter.consume(`pwg:user:${input.username}`)
  return ipOk && userOk
}

export type AttemptVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number }

export async function appSignInAttempt(input: { ip: string; username: string }): Promise<AttemptVerdict> {
  const keys = [`pwg:ip:${input.ip}`, `pwg:user:${input.username}`]
  const verdicts = await Promise.all(keys.map(async (key) => ({ key, ok: await passwordGrantLimiter.consume(key) })))
  const refused = verdicts.filter((verdict) => !verdict.ok)
  if (refused.length === 0) return { allowed: true }
  const waits = await Promise.all(refused.map((verdict) => passwordGrantLimiter.retryAfterSeconds(verdict.key)))
  return { allowed: false, retryAfterSeconds: Math.max(1, ...waits) }
}

export async function consumeChangePasswordAttempt(input: { ip: string; username: string }): Promise<boolean> {
  const ipOk = await passwordGrantLimiter.consume(`pwc:ip:${input.ip}`)
  const userOk = await passwordGrantLimiter.consume(`pwc:user:${input.username}`)
  return ipOk && userOk
}

export async function consumeSetupAttempt(input: { ip: string }): Promise<boolean> {
  return await setupLimiter.consume(`setup:ip:${input.ip}`)
}
