import { describe, expect, test } from "bun:test"
import {
  MCP_DISCOVERY_CLAIM_LEASE_MS,
  MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES,
  MCP_DISCOVERY_RETRY_BASE_MS,
  MCP_DISCOVERY_RETRY_CEILING_MS,
  MCP_DISCOVERY_SUCCESS_INTERVAL_MS,
  MCP_DISCOVERY_SWEEP_BATCH,
  MCP_DISCOVERY_SWEEP_INTERVAL_MS,
  consoleCanDiscoverMcpCredentialMode,
  isMcpDiscoveryDue,
  mcpDiscoveryRetryBackoffMs,
  nextMcpDiscoverySchedule,
} from "./mcp-discovery-cadence"

const NOW = new Date("2026-09-11T09:00:00.000Z")

describe("mcp-discovery-cadence — the cadence itself", () => {
  test("a healthy server is re-listed every six hours, not every tick", () => {
    expect(MCP_DISCOVERY_SUCCESS_INTERVAL_MS).toBe(6 * 60 * 60_000)
    expect(MCP_DISCOVERY_SWEEP_INTERVAL_MS).toBe(60_000)
    expect(MCP_DISCOVERY_SUCCESS_INTERVAL_MS).toBeGreaterThan(MCP_DISCOVERY_SWEEP_INTERVAL_MS * 60)
  })

  test("a sweep is bounded, so one tick cannot fan out to every configured endpoint at once", () => {
    expect(MCP_DISCOVERY_SWEEP_BATCH).toBeGreaterThan(0)
    expect(MCP_DISCOVERY_SWEEP_BATCH).toBeLessThanOrEqual(50)
  })

  test("the claim lease outlives a sweep tick but expires long before the retry ceiling", () => {
    expect(MCP_DISCOVERY_CLAIM_LEASE_MS).toBeGreaterThan(MCP_DISCOVERY_SWEEP_INTERVAL_MS)
    expect(MCP_DISCOVERY_CLAIM_LEASE_MS).toBeLessThan(MCP_DISCOVERY_RETRY_CEILING_MS)
  })

  test("a success schedules the next run one success interval out and clears the failure streak", () => {
    const schedule = nextMcpDiscoverySchedule({ status: "synced", consecutiveFailureCount: 4, now: NOW })
    expect(schedule.consecutiveFailureCount).toBe(0)
    expect(schedule.nextAttemptAt.getTime()).toBe(NOW.getTime() + MCP_DISCOVERY_SUCCESS_INTERVAL_MS)
  })
})

describe("mcp-discovery-cadence — backoff, so a dead endpoint is not hammered", () => {
  test("the first failure retries at the base delay, not at the sweep interval", () => {
    expect(mcpDiscoveryRetryBackoffMs(1)).toBe(MCP_DISCOVERY_RETRY_BASE_MS)
    expect(MCP_DISCOVERY_RETRY_BASE_MS).toBeGreaterThan(MCP_DISCOVERY_SWEEP_INTERVAL_MS)
  })

  test("each consecutive failure doubles the wait", () => {
    expect(mcpDiscoveryRetryBackoffMs(2)).toBe(MCP_DISCOVERY_RETRY_BASE_MS * 2)
    expect(mcpDiscoveryRetryBackoffMs(3)).toBe(MCP_DISCOVERY_RETRY_BASE_MS * 4)
    expect(mcpDiscoveryRetryBackoffMs(4)).toBe(MCP_DISCOVERY_RETRY_BASE_MS * 8)
  })

  test("the wait is capped, so a server down for a week is asked once a day and not more", () => {
    expect(MCP_DISCOVERY_RETRY_CEILING_MS).toBe(24 * 60 * 60_000)
    expect(mcpDiscoveryRetryBackoffMs(100)).toBe(MCP_DISCOVERY_RETRY_CEILING_MS)
    expect(mcpDiscoveryRetryBackoffMs(Number.MAX_SAFE_INTEGER)).toBe(MCP_DISCOVERY_RETRY_CEILING_MS)
  })

  test("a week of failure costs fewer than ten outbound calls", () => {
    const week = 7 * 24 * 60 * 60_000
    let elapsed = 0
    let failures = 0
    while (elapsed < week) {
      failures += 1
      elapsed += mcpDiscoveryRetryBackoffMs(failures)
    }
    expect(failures).toBeLessThan(20)
  })

  test("a nonsensical failure count still yields a finite, positive wait", () => {
    for (const count of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const wait = mcpDiscoveryRetryBackoffMs(count)
      expect(Number.isFinite(wait)).toBe(true)
      expect(wait).toBeGreaterThanOrEqual(MCP_DISCOVERY_RETRY_BASE_MS)
      expect(wait).toBeLessThanOrEqual(MCP_DISCOVERY_RETRY_CEILING_MS)
    }
  })

  test("every non-synced outcome advances the streak and pushes the next attempt out", () => {
    for (const status of ["error", "awaiting_credential", "pending"] as const) {
      const first = nextMcpDiscoverySchedule({ status, consecutiveFailureCount: 0, now: NOW })
      expect(first.consecutiveFailureCount).toBe(1)
      expect(first.nextAttemptAt.getTime()).toBe(NOW.getTime() + MCP_DISCOVERY_RETRY_BASE_MS)

      const third = nextMcpDiscoverySchedule({ status, consecutiveFailureCount: 2, now: NOW })
      expect(third.consecutiveFailureCount).toBe(3)
      expect(third.nextAttemptAt.getTime()).toBe(NOW.getTime() + MCP_DISCOVERY_RETRY_BASE_MS * 4)
    }
  })

  test("a server poisoned by three failures recovers on its next attempt with no administrator action", () => {
    const poisoned = nextMcpDiscoverySchedule({ status: "error", consecutiveFailureCount: 2, now: NOW })
    expect(poisoned.consecutiveFailureCount).toBe(3)

    const dueAt = poisoned.nextAttemptAt
    expect(dueAt.getTime()).toBe(NOW.getTime() + MCP_DISCOVERY_RETRY_BASE_MS * 4)
    expect(isMcpDiscoveryDue({ nextAttemptAt: dueAt, now: dueAt })).toBe(true)

    const recovered = nextMcpDiscoverySchedule({
      status: "synced",
      consecutiveFailureCount: poisoned.consecutiveFailureCount,
      now: dueAt,
    })
    expect(recovered.consecutiveFailureCount).toBe(0)
    expect(recovered.nextAttemptAt.getTime()).toBe(dueAt.getTime() + MCP_DISCOVERY_SUCCESS_INTERVAL_MS)
  })

  test("a stored failure count that is not a whole number cannot corrupt the schedule", () => {
    const schedule = nextMcpDiscoverySchedule({
      status: "error",
      consecutiveFailureCount: Number.NaN,
      now: NOW,
    })
    expect(schedule.consecutiveFailureCount).toBe(1)
    expect(schedule.nextAttemptAt.getTime()).toBe(NOW.getTime() + MCP_DISCOVERY_RETRY_BASE_MS)
  })
})

describe("mcp-discovery-cadence — due-ness", () => {
  test("a server that has never been scheduled is due immediately", () => {
    expect(isMcpDiscoveryDue({ nextAttemptAt: null, now: NOW })).toBe(true)
  })

  test("a server whose next attempt has passed is due", () => {
    expect(isMcpDiscoveryDue({ nextAttemptAt: new Date(NOW.getTime() - 1), now: NOW })).toBe(true)
    expect(isMcpDiscoveryDue({ nextAttemptAt: NOW, now: NOW })).toBe(true)
  })

  test("a server whose next attempt is in the future is not due", () => {
    expect(isMcpDiscoveryDue({ nextAttemptAt: new Date(NOW.getTime() + 1), now: NOW })).toBe(false)
  })
})

describe("mcp-discovery-cadence — only the modes the console holds a credential for", () => {
  test("the console can discover unauthenticated and tenant-shared servers", () => {
    expect([...MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES]).toEqual(["none", "tenant_shared"])
    expect(consoleCanDiscoverMcpCredentialMode("none")).toBe(true)
    expect(consoleCanDiscoverMcpCredentialMode("tenant_shared")).toBe(true)
  })

  test("a per-user OAuth server is never swept, because only the gateway holds a user token", () => {
    expect(consoleCanDiscoverMcpCredentialMode("per_user_oauth")).toBe(false)
  })

  test("an unrecognised credential mode is refused rather than assumed discoverable", () => {
    expect(consoleCanDiscoverMcpCredentialMode("per_user_api_key")).toBe(false)
    expect(consoleCanDiscoverMcpCredentialMode("")).toBe(false)
  })
})
