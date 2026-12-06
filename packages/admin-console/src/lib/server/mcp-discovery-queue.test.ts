import { describe, expect, test } from "bun:test"
import { queueMcpDiscoveryForSave } from "./mcp-discovery-queue"
import type { McpDiscoveryRequeueState } from "./mcp-discovery-requeue"
import type { McpDiscoveryScheduleStore } from "./mcp-discovery-scheduler"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
const NOW = new Date("2026-09-11T09:00:00.000Z")

function state(overrides: Partial<McpDiscoveryRequeueState> = {}): McpDiscoveryRequeueState {
  return {
    type: "remote",
    url: "https://mcp.acme.example/mcp",
    slug: "acme",
    credentialMode: "tenant_shared",
    enabled: true,
    approvalState: "approved",
    connectTimeoutMs: 30_000,
    headers: {},
    ...overrides,
  }
}

function fakeStore(options: { synced?: boolean; requeueFails?: boolean } = {}) {
  const requeues: Array<{ tenantId: string; mcpServerId: string; now: Date }> = []
  const syncedQueries: Array<{ tenantId: string; mcpServerId: string }> = []
  const store: McpDiscoveryScheduleStore = {
    async listDueServers() {
      return []
    },
    async claimServer() {
      return true
    },
    async requeueServer(input) {
      if (options.requeueFails) throw new Error("database unavailable")
      requeues.push(input)
    },
    async hasSyncedCatalogue(input) {
      syncedQueries.push(input)
      return options.synced ?? false
    },
    async recordAudit() {},
  }
  return { store, requeues, syncedQueries }
}

describe("mcp-discovery-queue — a save asks for a run, it does not make the outbound call", () => {
  test("a created discoverable server is marked due immediately", async () => {
    const { store, requeues } = fakeStore()
    const reason = await queueMcpDiscoveryForSave({
      tenantId: TENANT,
      mcpServerId: SERVER_ID,
      before: null,
      after: state(),
      credentialTouched: false,
      store,
      now: () => NOW,
    })
    expect(reason).toBe("created")
    expect(requeues).toEqual([{ tenantId: TENANT, mcpServerId: SERVER_ID, now: NOW }])
  })

  test("a save that changes nothing relevant writes nothing", async () => {
    const { store, requeues } = fakeStore({ synced: true })
    const reason = await queueMcpDiscoveryForSave({
      tenantId: TENANT,
      mcpServerId: SERVER_ID,
      before: state(),
      after: state(),
      credentialTouched: false,
      store,
      now: () => NOW,
    })
    expect(reason).toBeNull()
    expect(requeues).toEqual([])
  })

  test("a per-user OAuth server is never queued, and the console never asks the database about it", async () => {
    const { store, requeues, syncedQueries } = fakeStore()
    const reason = await queueMcpDiscoveryForSave({
      tenantId: TENANT,
      mcpServerId: SERVER_ID,
      before: state({ credentialMode: "tenant_shared" }),
      after: state({ credentialMode: "per_user_oauth" }),
      credentialTouched: true,
      store,
      now: () => NOW,
    })
    expect(reason).toBeNull()
    expect(requeues).toEqual([])
    expect(syncedQueries).toEqual([])
  })

  test("the never-listed check is scoped to the caller's tenant", async () => {
    const { store, syncedQueries } = fakeStore()
    await queueMcpDiscoveryForSave({
      tenantId: TENANT,
      mcpServerId: SERVER_ID,
      before: state({ enabled: false }),
      after: state(),
      credentialTouched: false,
      store,
      now: () => NOW,
    })
    expect(syncedQueries).toEqual([{ tenantId: TENANT, mcpServerId: SERVER_ID }])
  })

  test("a queue write that fails does not throw, so it can never fail the save", async () => {
    const { store } = fakeStore({ requeueFails: true })
    const reason = await queueMcpDiscoveryForSave({
      tenantId: TENANT,
      mcpServerId: SERVER_ID,
      before: null,
      after: state(),
      credentialTouched: false,
      store,
      now: () => NOW,
    })
    expect(reason).toBeNull()
  })
})
