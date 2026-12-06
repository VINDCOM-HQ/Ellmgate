import { checkEngineCompatibility, connectEngine, renderEngineRefusal } from "@ellmgate-ai/sdk"

export type ServerHealth = { healthy: boolean; version?: string; refusal?: string }

interface CheckServerHealthOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT_MS = 3000

export async function checkServerHealth(
  url: string,
  fetch: typeof globalThis.fetch,
  opts?: CheckServerHealthOptions,
): Promise<ServerHealth> {
  const signal = opts?.signal ?? AbortSignal.timeout(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const api = connectEngine({ baseUrl: url, fetch, signal })
  return checkEngineCompatibility(api)
    .then((result): ServerHealth => {
      if (result.compatible) return { healthy: true, version: result.version.version }
      if (result.refusal.updateRequired) return { healthy: false, refusal: renderEngineRefusal(result.refusal) }
      return { healthy: false }
    })
    .catch(() => ({ healthy: false }))
}

export const OFFLINE_AFTER_MISSES = 2

export type HealthReading = { current: boolean | undefined; healthy: boolean; misses: number }

export function settledHealth(reading: HealthReading): { shown: boolean; misses: number } {
  if (reading.healthy) return { shown: true, misses: 0 }
  const misses = reading.misses + 1
  const holdHealthy = reading.current === true && misses < OFFLINE_AFTER_MISSES
  return { shown: holdHealthy, misses }
}
