import { nowMs as consoleNowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"

export const GATEWAY_POLLERS_KEY = "enrollment:gateway-pollers"
export const GATEWAY_POLLER_TTL_SECONDS = 600
export const DEVICE_ENFORCEMENT_CAPABILITY = "device-assertion-v1"
export const REPORT_MODE_CAPABILITY = "device-policy-report-v1"
export const MANAGED_LOGGING_CAPABILITY = "managed-logging-v1"
const REPLICA_HEADER = "x-ellmgate-gateway-replica"
const CAPABILITIES_HEADER = "x-ellmgate-gateway-capabilities"
const MAX_POLLERS = 64
export const GATEWAY_POLLERS_LISTED = 64
const LISTED_CAPABILITIES = [DEVICE_ENFORCEMENT_CAPABILITY, REPORT_MODE_CAPABILITY] as const
const MAX_CAPABILITIES = 8

const Replica = z.string().uuid()
const Capabilities = z
  .string()
  .max(256)
  .regex(/^[a-z0-9-]{1,32}(,[a-z0-9-]{1,32})*$/)

const StoredPoller = z.strictObject({
  capabilities: z.array(z.string().max(32)).max(MAX_CAPABILITIES),
  lastSeenMs: z.number().int().nonnegative(),
})

export type GatewayPoller = {
  readonly replica: string
  readonly capabilities: readonly string[]
  readonly lastSeenMs: number
}

export type PollerIdentity = { readonly replica: string; readonly capabilities: readonly string[] }

export function pollerIdentity(request: Request): PollerIdentity {
  const replica = Replica.safeParse(request.headers.get(REPLICA_HEADER)?.toLowerCase())
  if (!replica.success) throw validationError(REPLICA_HEADER, "Must be the gateway replica's UUID")
  const advertised = request.headers.get(CAPABILITIES_HEADER)
  if (advertised === null) return { replica: replica.data, capabilities: [] }
  const capabilities = Capabilities.safeParse(advertised)
  if (!capabilities.success) {
    throw validationError(CAPABILITIES_HEADER, "Must be a comma-separated list of lower-case capability tokens")
  }
  const list = capabilities.data.split(",")
  if (list.length > MAX_CAPABILITIES) throw validationError(CAPABILITIES_HEADER, "Lists more than eight capabilities")
  return { replica: replica.data, capabilities: list }
}

export function recentPollers(pollers: readonly GatewayPoller[], nowMs: number): GatewayPoller[] {
  return pollers.filter((poller) => nowMs - poller.lastSeenMs <= GATEWAY_POLLER_TTL_SECONDS * 1000)
}

function missingCapabilities(poller: GatewayPoller): number {
  return LISTED_CAPABILITIES.filter((capability) => !poller.capabilities.includes(capability)).length
}

export function listedPollers(pollers: readonly GatewayPoller[]): GatewayPoller[] {
  return [...pollers]
    .sort((a, b) => missingCapabilities(b) - missingCapabilities(a) || b.lastSeenMs - a.lastSeenMs)
    .slice(0, GATEWAY_POLLERS_LISTED)
}

function allRecentPollersHave(pollers: readonly GatewayPoller[], nowMs: number, capability: string): boolean {
  const recent = recentPollers(pollers, nowMs)
  return recent.length > 0 && recent.every((poller) => poller.capabilities.includes(capability))
}

export function allRecentPollersEnforce(pollers: readonly GatewayPoller[], nowMs: number): boolean {
  return allRecentPollersHave(pollers, nowMs, DEVICE_ENFORCEMENT_CAPABILITY)
}

export function allRecentPollersSupportReport(pollers: readonly GatewayPoller[], nowMs: number): boolean {
  return allRecentPollersHave(pollers, nowMs, REPORT_MODE_CAPABILITY)
}

export function pollersMissingManagedLogging(pollers: readonly GatewayPoller[] | null, nowMs: number): GatewayPoller[] {
  if (pollers === null) return []
  return recentPollers(pollers, nowMs).filter((poller) => !poller.capabilities.includes(MANAGED_LOGGING_CAPABILITY))
}

export function allRecentPollersSupportLogging(pollers: readonly GatewayPoller[] | null, nowMs: number): boolean {
  return pollersMissingManagedLogging(pollers, nowMs).length === 0
}

export async function recordGatewayPoller(request: Request, nowMs: number = consoleNowMs()): Promise<void> {
  const identity = pollerIdentity(request)
  try {
    const redis = await getCommandClient()
    if (!redis) return
    await redis.hset(
      GATEWAY_POLLERS_KEY,
      identity.replica,
      JSON.stringify({ capabilities: identity.capabilities, lastSeenMs: Math.floor(nowMs) }),
    )
    await redis.expire(GATEWAY_POLLERS_KEY, GATEWAY_POLLER_TTL_SECONDS)
    if ((await redis.hlen(GATEWAY_POLLERS_KEY)) > MAX_POLLERS) {
      const stale = (await readFrom(redis, nowMs)).filter((poller) => !recentPollers([poller], nowMs).length)
      if (stale.length > 0) await redis.hdel(GATEWAY_POLLERS_KEY, ...stale.map((poller) => poller.replica))
    }
  } catch (error) {
    logger.warn("gateway poller could not be recorded", { error: error instanceof Error ? error.name : "unknown" })
  }
}

type HashReader = { hgetall: (key: string) => Promise<Record<string, string>> }

async function readFrom(redis: HashReader, nowMs: number): Promise<GatewayPoller[]> {
  const entries = await redis.hgetall(GATEWAY_POLLERS_KEY)
  return Object.entries(entries).flatMap(([replica, raw]) => {
    try {
      const parsed = StoredPoller.safeParse(JSON.parse(raw))
      return parsed.success && parsed.data.lastSeenMs <= nowMs + GATEWAY_POLLER_TTL_SECONDS * 1000
        ? [{ replica, ...parsed.data }]
        : []
    } catch {
      return []
    }
  })
}

export async function readGatewayPollers(nowMs: number = consoleNowMs()): Promise<GatewayPoller[] | null> {
  try {
    const redis = await getCommandClient()
    if (!redis) return null
    return recentPollers(await readFrom(redis, nowMs), nowMs)
  } catch {
    return null
  }
}
