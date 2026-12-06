import { test, expect, describe } from "bun:test"
import { z } from "zod"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { DeviceConfigEvents } from "@vindcom/platform-core/device-api/config-events"
import { agentHeartbeatStatus } from "../src/lib/utils/agent-fleet-status"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"

describe("Heartbeat contract", () => {
  const base = { hostname: "dev-machine", agentVersion: "1.1.53", agentType: "desktop", sessionCount: 3 }

  test("accepts a full heartbeat", () => {
    expect(DeviceHeartbeat.Request.safeParse({ ...base, uptimeSeconds: 7200 }).success).toBe(true)
  })

  test("refuses the retired uptime field, a missing agent type and an unknown field", () => {
    expect(DeviceHeartbeat.Request.safeParse({ ...base, uptime: 7200 }).success).toBe(false)
    const withoutType = { hostname: "h", agentVersion: "1", sessionCount: 0, uptimeSeconds: 0 }
    expect(DeviceHeartbeat.Request.safeParse(withoutType).success).toBe(false)
    expect(DeviceHeartbeat.Request.safeParse({ ...base, uptimeSeconds: 1, extra: true }).success).toBe(false)
  })

  test("refuses an empty or over-long hostname", () => {
    expect(DeviceHeartbeat.Request.safeParse({ ...base, uptimeSeconds: 1, hostname: "" }).success).toBe(false)
    const longHost = { ...base, uptimeSeconds: 1, hostname: "a".repeat(256) }
    expect(DeviceHeartbeat.Request.safeParse(longHost).success).toBe(false)
  })
})

const deregisterSchema = z.object({
  hostname: z.string().min(1).max(255),
})

describe("Deregistration schema", () => {
  test("accepts valid hostname", () => {
    const result = deregisterSchema.safeParse({ hostname: "dev-machine" })
    expect(result.success).toBe(true)
  })

  test("rejects empty hostname", () => {
    const result = deregisterSchema.safeParse({ hostname: "" })
    expect(result.success).toBe(false)
  })

  test("rejects missing hostname", () => {
    const result = deregisterSchema.safeParse({})
    expect(result.success).toBe(false)
  })

  test("rejects hostname over 255 chars", () => {
    const result = deregisterSchema.safeParse({ hostname: "a".repeat(256) })
    expect(result.success).toBe(false)
  })

  test("accepts hostname at 255 chars", () => {
    const result = deregisterSchema.safeParse({ hostname: "a".repeat(255) })
    expect(result.success).toBe(true)
  })
})

const updateTenantSchema = z
  .object({
    name: z.string().min(1).max(255),
    slug: z.string().min(1).max(128),
    configTtlHours: z.number().int().min(1).max(8760),
  })
  .partial()

describe("Tenant update schema (configTtlHours)", () => {
  test("accepts configTtlHours in range", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 168 })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.configTtlHours).toBe(168)
    }
  })

  test("accepts minimum configTtlHours (1)", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 1 })
    expect(result.success).toBe(true)
  })

  test("accepts maximum configTtlHours (8760)", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 8760 })
    expect(result.success).toBe(true)
  })

  test("rejects configTtlHours below 1", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 0 })
    expect(result.success).toBe(false)
  })

  test("rejects configTtlHours above 8760", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 8761 })
    expect(result.success).toBe(false)
  })

  test("rejects non-integer configTtlHours", () => {
    const result = updateTenantSchema.safeParse({ configTtlHours: 72.5 })
    expect(result.success).toBe(false)
  })

  test("configTtlHours is optional in partial schema", () => {
    const result = updateTenantSchema.safeParse({ name: "New Name" })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.configTtlHours).toBeUndefined()
    }
  })
})

describe("SSE endpoint contract", () => {
  test("config_changed event has correct SSE format", () => {
    const source = "models"
    const payload = JSON.stringify({ source, changedAt: new Date().toISOString() })
    const sseEvent = `event: config_changed\ndata: ${payload}\n\n`

    expect(sseEvent).toContain("event: config_changed\n")
    expect(sseEvent).toContain("data: ")
    expect(sseEvent).toMatch(/\n\n$/)

    const dataLine = sseEvent.split("\n").find((l) => l.startsWith("data: "))!
    const parsedPayload = DeviceConfigEvents.ConfigChanged.parse(JSON.parse(dataLine.slice(6)))
    expect(parsedPayload.source).toBe("models")
    expect(Date.parse(parsedPayload.changedAt)).toBeGreaterThan(0)
  })

  test("keepalive comment format is valid SSE", () => {
    const keepalive = ":keepalive\n\n"
    expect(keepalive).toMatch(/^:/)
    expect(keepalive).toMatch(/\n\n$/)
  })

  test("retry directive format is valid SSE", () => {
    const retry = "retry: 5000\n\n"
    expect(retry).toMatch(/^retry: \d+\n/)
  })
})

describe("Config publisher message format", () => {
  test("channel name follows pattern config:changed:{tenantId}", () => {
    const tenantId = UUID_A
    const channel = `config:changed:${tenantId}`
    expect(channel).toBe(`config:changed:${UUID_A}`)
    expect(channel).toMatch(/^config:changed:[a-f0-9-]+$/)
  })

  test("payload is the device API config change event", () => {
    const parsed = DeviceConfigEvents.ConfigChanged.parse({ source: "models", changedAt: new Date().toISOString() })
    expect(parsed.source).toBe("models")
    expect(Date.parse(parsed.changedAt)).toBeGreaterThan(0)
    expect(DeviceConfigEvents.ConfigChanged.safeParse({ source: "models", changedAt: Date.now() }).success).toBe(false)
    expect(DeviceConfigEvents.ConfigChanged.safeParse({ source: "models", timestamp: Date.now() }).success).toBe(false)
  })

  test("various CRUD sources are valid strings", () => {
    const sources = [
      "models",
      "personas",
      "mcp-servers",
      "config-lists",
      "commands",
      "roles",
      "policies",
      "branding",
      "memory",
      "web-search",
      "tenant",
    ]
    for (const source of sources) {
      expect(DeviceConfigEvents.ConfigChanged.safeParse({ source, changedAt: new Date().toISOString() }).success).toBe(
        true,
      )
    }
  })
})

describe("Agent status computation", () => {
  const getStatus = agentHeartbeatStatus

  test("null lastHeartbeat returns offline", () => {
    expect(getStatus(null)).toBe("offline")
  })

  test("recent heartbeat (< 2min) returns online", () => {
    const recent = new Date(Date.now() - 30_000).toISOString()
    expect(getStatus(recent)).toBe("online")
  })

  test("heartbeat 5 minutes ago returns stale", () => {
    const stale = new Date(Date.now() - 5 * 60_000).toISOString()
    expect(getStatus(stale)).toBe("stale")
  })

  test("heartbeat 15 minutes ago returns offline", () => {
    const old = new Date(Date.now() - 15 * 60_000).toISOString()
    expect(getStatus(old)).toBe("offline")
  })

  test("heartbeat exactly at 2 min boundary returns stale", () => {
    const boundary = new Date(Date.now() - 2 * 60_000).toISOString()
    expect(getStatus(boundary)).toBe("stale")
  })

  test("heartbeat exactly at 10 min boundary returns offline", () => {
    const boundary = new Date(Date.now() - 10 * 60_000).toISOString()
    expect(getStatus(boundary)).toBe("offline")
  })
})

describe("Uptime formatting", () => {
  function formatUptime(seconds: number): string {
    if (seconds < 60) return `${seconds}s`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
    const hours = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    if (hours < 24) return `${hours}h ${mins}m`
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return `${days}d ${remHours}h`
  }

  test("formats seconds", () => {
    expect(formatUptime(45)).toBe("45s")
  })

  test("formats minutes", () => {
    expect(formatUptime(300)).toBe("5m")
  })

  test("formats hours and minutes", () => {
    expect(formatUptime(3900)).toBe("1h 5m")
  })

  test("formats days and hours", () => {
    expect(formatUptime(90000)).toBe("1d 1h")
  })

  test("formats zero seconds", () => {
    expect(formatUptime(0)).toBe("0s")
  })

  test("formats exactly 1 hour", () => {
    expect(formatUptime(3600)).toBe("1h 0m")
  })

  test("formats exactly 24 hours", () => {
    expect(formatUptime(86400)).toBe("1d 0h")
  })
})
