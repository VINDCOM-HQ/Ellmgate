import type { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"

export const DEVICE_POLICY_REPORT_TTL_MS = 60_000
const MAX_ENTRIES = 64

type Entry<T> = { readonly tenantId: string; readonly expiresAt: number; readonly value: Promise<T> }

export type ReportCache<T> = {
  readonly get: (tenantId: string, window: string, nowMs: number, load: () => Promise<T>) => Promise<T>
  readonly forget: (tenantId?: string) => void
}

export function createReportCache<T>(): ReportCache<T> {
  const entries = new Map<string, Entry<T>>()

  const evictOldest = (): void => {
    while (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next()
      if (oldest.done) return
      entries.delete(oldest.value)
    }
  }

  const get = async (tenantId: string, window: string, nowMs: number, load: () => Promise<T>): Promise<T> => {
    const key = `${tenantId}|${window}`
    const hit = entries.get(key)
    if (hit && hit.expiresAt > nowMs) return hit.value
    entries.delete(key)
    evictOldest()
    const value = load()
    entries.set(key, { tenantId, expiresAt: nowMs + DEVICE_POLICY_REPORT_TTL_MS, value })
    try {
      return await value
    } catch (error) {
      if (entries.get(key)?.value === value) entries.delete(key)
      throw error
    }
  }

  const forget = (tenantId?: string): void => {
    for (const [key, entry] of entries) {
      if (tenantId === undefined || entry.tenantId === tenantId) entries.delete(key)
    }
  }

  return { get, forget }
}

export const devicePolicyReports = createReportCache<DevicePolicyTelemetry.Report>()
