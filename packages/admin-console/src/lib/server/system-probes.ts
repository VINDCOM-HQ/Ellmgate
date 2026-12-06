import { sql } from "drizzle-orm"
import type { SystemHealth } from "@vindcom/platform-core/schemas/system-health"
import { getCommandClient, isRedisAvailable } from "#lib/server/redis.ts"

const DISCONNECTED: SystemHealth.Probe = { state: "disconnected", latencyMs: null }

async function timed(check: () => Promise<boolean>): Promise<SystemHealth.Probe> {
  const start = performance.now()
  try {
    if (!(await check())) return DISCONNECTED
    return { state: "connected", latencyMs: Math.round(performance.now() - start) }
  } catch {
    return DISCONNECTED
  }
}

async function pingDatabase(): Promise<boolean> {
  const { db } = await import("#db")
  await db().execute(sql`SELECT 1`)
  return true
}

async function pingRedis(): Promise<boolean> {
  if (!isRedisAvailable()) return false
  const client = await getCommandClient()
  if (!client) return false
  await client.ping()
  return true
}

export function probeDatabase(): Promise<SystemHealth.Probe> {
  return timed(pingDatabase)
}

export function probeRedis(): Promise<SystemHealth.Probe> {
  return timed(pingRedis)
}
