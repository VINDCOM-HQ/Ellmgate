import { describe, expect, test } from "bun:test"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import type { mcpServerDiscoveryTable } from "#schema"
import { observedCatalogueOf } from "./mcp-observed-catalogue-store"

type Row = typeof mcpServerDiscoveryTable.$inferSelect

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    tenantId: "00000000-0000-4000-8000-000000000002",
    mcpServerId: "00000000-0000-4000-8000-000000000003",
    protocolVersion: "2025-11-25",
    serverName: "jira",
    serverVersion: "1.2.0",
    serverTitle: null,
    serverInstructions: "Use responsibly.",
    capabilityFlags: { tools: { listChanged: true } },
    discoveryStatus: "synced",
    discoveryCredentialMode: "none",
    observedByUserId: null,
    catalogueHash: "b".repeat(64),
    catalogueVersion: 4,
    toolCount: 3,
    approvedToolCount: 2,
    blockedToolCount: 0,
    pendingToolCount: 1,
    driftedToolCount: 0,
    lastSyncedAt: new Date("2026-11-17T01:30:00Z"),
    lastAttemptedAt: null,
    nextAttemptAt: null,
    consecutiveFailureCount: 0,
    syncError: null,
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: new Date("2026-11-17T01:30:00Z"),
    ...overrides,
  }
}

describe("observedCatalogueOf", () => {
  test("maps the stored discovery record onto the contract representation", () => {
    const catalogue = observedCatalogueOf(row())
    expect(catalogue).toEqual({
      mcpServerId: "00000000-0000-4000-8000-000000000003",
      status: "synced",
      catalogueVersion: 4,
      catalogueHash: "b".repeat(64),
      protocolVersion: "2025-11-25",
      serverInfo: { name: "jira", version: "1.2.0", title: null },
      toolCount: 3,
      approvedToolCount: 2,
      blockedToolCount: 0,
      pendingToolCount: 1,
      driftedToolCount: 0,
      lastSyncedAt: "2026-11-17T01:30:00.000Z",
    })
    expect(GatewayCatalogueApi.ObservedCatalogue.safeParse(catalogue).success).toBe(true)
  })

  test("never carries the server's free-text instructions, capabilities or tenant", () => {
    const text = JSON.stringify(observedCatalogueOf(row()))
    expect(text).not.toContain("Use responsibly.")
    expect(text).not.toContain("listChanged")
    expect(text).not.toContain("00000000-0000-4000-8000-000000000002")
  })

  test("a record that was never synced has a null sync time and hash", () => {
    const catalogue = observedCatalogueOf(row({ lastSyncedAt: null, catalogueHash: null, discoveryStatus: "pending" }))
    expect(catalogue.lastSyncedAt).toBeNull()
    expect(catalogue.catalogueHash).toBeNull()
    expect(catalogue.status).toBe("pending")
  })
})
