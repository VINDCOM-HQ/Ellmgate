import { nowMs as consoleNowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"

export const GATEWAY_FEED_POLL_KEY = "enrollment:gateway-feed-v2:last-poll"
export const GATEWAY_FEED_POLL_TTL_SECONDS = 600
export const GATEWAY_FEED_CONFIRMED_SECONDS = 300

export const GatewayFeedState = z.enum(["confirmed", "stale", "never", "unknown"])
export type GatewayFeedState = z.infer<typeof GatewayFeedState>

export type GatewayFeedStatus = {
  readonly state: GatewayFeedState
  readonly lastPollAt: string | null
}

const PollValue = z.string().regex(/^[0-9]{1,16}$/)

export async function recordGatewayFeedPoll(nowMs: number = consoleNowMs()): Promise<void> {
  try {
    const redis = await getCommandClient()
    if (!redis) return
    await redis.set(GATEWAY_FEED_POLL_KEY, String(Math.floor(nowMs)), "EX", GATEWAY_FEED_POLL_TTL_SECONDS)
  } catch (error) {
    logger.warn("gateway revocation feed poll could not be recorded", {
      error: error instanceof Error ? error.name : "unknown",
    })
  }
}

export function gatewayFeedStatus(raw: string | null, nowMs: number): GatewayFeedStatus {
  const parsed = PollValue.safeParse(raw)
  if (!parsed.success) return { state: "never", lastPollAt: null }
  const at = Number(parsed.data)
  const lastPollAt = new Date(at).toISOString()
  const age = nowMs - at
  const confirmed = age >= -GATEWAY_FEED_CONFIRMED_SECONDS * 1000 && age <= GATEWAY_FEED_CONFIRMED_SECONDS * 1000
  return { state: confirmed ? "confirmed" : "stale", lastPollAt }
}

export async function readGatewayFeedStatus(nowMs: number = consoleNowMs()): Promise<GatewayFeedStatus> {
  try {
    const redis = await getCommandClient()
    if (!redis) return { state: "unknown", lastPollAt: null }
    return gatewayFeedStatus(await redis.get(GATEWAY_FEED_POLL_KEY), nowMs)
  } catch {
    return { state: "unknown", lastPollAt: null }
  }
}
