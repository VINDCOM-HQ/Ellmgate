import { describe, expect, test } from "bun:test"
import {
  pendingMcpDiscoverySummary,
  summariseMcpDiscoveryRows,
  type McpDiscoverySummaryRow,
} from "./mcp-discovery-summary"

function row(overrides: Partial<McpDiscoverySummaryRow> = {}): McpDiscoverySummaryRow {
  return {
    mcpServerId: "srv-1",
    discoveryStatus: "synced",
    syncError: null,
    lastSyncedAt: new Date("2026-09-11T08:00:00.000Z"),
    lastAttemptedAt: new Date("2026-09-11T08:00:00.000Z"),
    nextAttemptAt: new Date("2026-09-11T14:00:00.000Z"),
    consecutiveFailureCount: 0,
    ...overrides,
  }
}

describe("mcp-discovery-summary — what the server list is told about discovery", () => {
  test("timestamps travel as ISO strings, so the client never has to guess a format", () => {
    const summary = summariseMcpDiscoveryRows([row()]).get("srv-1")
    expect(summary?.lastSyncedAt).toBe("2026-09-11T08:00:00.000Z")
    expect(summary?.nextAttemptAt).toBe("2026-09-11T14:00:00.000Z")
  })

  test("a failing run carries its status, its console-authored reason and its streak", () => {
    const summary = summariseMcpDiscoveryRows([
      row({
        discoveryStatus: "error",
        syncError: "Could not reach the MCP endpoint",
        lastSyncedAt: null,
        consecutiveFailureCount: 4,
      }),
    ]).get("srv-1")
    expect(summary?.status).toBe("error")
    expect(summary?.syncError).toBe("Could not reach the MCP endpoint")
    expect(summary?.consecutiveFailureCount).toBe(4)
    expect(summary?.lastSyncedAt).toBeNull()
  })

  test("a server with no discovery row reads as pending, never as healthy", () => {
    const summary = pendingMcpDiscoverySummary()
    expect(summary.status).toBe("pending")
    expect(summary.lastSyncedAt).toBeNull()
    expect(summary.lastAttemptedAt).toBeNull()
    expect(summary.nextAttemptAt).toBeNull()
    expect(summary.syncError).toBeNull()
    expect(summary.consecutiveFailureCount).toBe(0)
  })

  test("a stored timestamp that arrived as a string is still normalised", () => {
    const summary = summariseMcpDiscoveryRows([
      row({ lastAttemptedAt: "2026-09-11T08:00:00.000Z" as unknown as Date }),
    ]).get("srv-1")
    expect(summary?.lastAttemptedAt).toBe("2026-09-11T08:00:00.000Z")
  })

  test("an unparseable timestamp is reported as absent rather than as a broken string", () => {
    const summary = summariseMcpDiscoveryRows([row({ nextAttemptAt: "not a date" as unknown as Date })]).get("srv-1")
    expect(summary?.nextAttemptAt).toBeNull()
  })

  test("a negative or missing streak is reported as zero", () => {
    expect(
      summariseMcpDiscoveryRows([row({ consecutiveFailureCount: -3 })]).get("srv-1")?.consecutiveFailureCount,
    ).toBe(0)
    expect(
      summariseMcpDiscoveryRows([row({ consecutiveFailureCount: undefined as unknown as number })]).get("srv-1")
        ?.consecutiveFailureCount,
    ).toBe(0)
  })

  test("each server gets its own summary", () => {
    const summaries = summariseMcpDiscoveryRows([
      row({ mcpServerId: "srv-1" }),
      row({ mcpServerId: "srv-2", discoveryStatus: "awaiting_credential" }),
    ])
    expect(summaries.get("srv-1")?.status).toBe("synced")
    expect(summaries.get("srv-2")?.status).toBe("awaiting_credential")
  })

  test("the summary carries no upstream error text and no credential", () => {
    const summary = summariseMcpDiscoveryRows([row()]).get("srv-1")
    expect(Object.keys(summary ?? {}).sort()).toEqual([
      "consecutiveFailureCount",
      "lastAttemptedAt",
      "lastSyncedAt",
      "nextAttemptAt",
      "status",
      "syncError",
    ])
  })
})
