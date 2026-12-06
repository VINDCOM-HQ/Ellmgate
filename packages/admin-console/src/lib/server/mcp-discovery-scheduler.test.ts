import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  MCP_DISCOVERY_SERVICE_ACTOR_ID,
  automaticDiscoveryIsWorthAuditing,
  sweepMcpDiscovery,
  type McpDiscoveryAuditEntry,
  type McpDiscoveryDueServer,
  type McpDiscoveryScheduleStore,
} from "./mcp-discovery-scheduler"
import { MCP_DISCOVERY_SWEEP_BATCH } from "./mcp-discovery-cadence"
import { runMcpDiscovery, type McpDiscoveryOutcome, type McpDiscoveryRequest } from "./mcp-discovery"
import type { McpExistingToolRow, McpToolIngestPlan } from "./mcp-discovery-ingest"
import type { McpDiscoveryStore } from "./mcp-discovery"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
const OTHER_SERVER_ID = "c0000000-0000-1000-8000-000000000004"
const NOW = new Date("2026-09-11T09:00:00.000Z")

function dueServer(overrides: Partial<McpDiscoveryDueServer> = {}): McpDiscoveryDueServer {
  return {
    tenantId: TENANT,
    mcpServerId: SERVER_ID,
    serverName: "Acme",
    credentialMode: "tenant_shared",
    consecutiveFailureCount: 0,
    ...overrides,
  }
}

function syncedOutcome(overrides: Partial<McpDiscoveryOutcome> = {}): McpDiscoveryOutcome {
  return {
    status: "synced",
    catalogueVersion: 3,
    catalogueHash: "a".repeat(64),
    added: [],
    removed: [],
    notObserved: [],
    definitionDrift: [],
    descriptionDrift: [],
    rejected: [],
    flaggedDescriptions: [],
    unchanged: 4,
    truncated: false,
    observedByUserId: null,
    discoveryCredentialMode: "tenant_shared",
    authorizationServer: null,
    error: null,
    ...overrides,
  }
}

interface Harness {
  readonly store: McpDiscoveryScheduleStore
  readonly requests: McpDiscoveryRequest[]
  readonly claims: Array<{ mcpServerId: string; leaseMs: number }>
  readonly audits: McpDiscoveryAuditEntry[]
  readonly listQueries: Array<{ now: Date; limit: number }>
}

function harness(options: {
  due?: McpDiscoveryDueServer[]
  claimable?: (serverId: string) => boolean
  outcome?: (serverId: string) => Promise<McpDiscoveryOutcome>
}): {
  dependencies: {
    store: McpDiscoveryScheduleStore
    now: () => Date
    runDiscovery: (request: McpDiscoveryRequest) => Promise<McpDiscoveryOutcome>
  }
  harness: Harness
} {
  const requests: McpDiscoveryRequest[] = []
  const claims: Array<{ mcpServerId: string; leaseMs: number }> = []
  const audits: McpDiscoveryAuditEntry[] = []
  const listQueries: Array<{ now: Date; limit: number }> = []

  const store: McpDiscoveryScheduleStore = {
    async listDueServers(input) {
      listQueries.push(input)
      return (options.due ?? [dueServer()]).slice(0, input.limit)
    },
    async claimServer(input) {
      claims.push({ mcpServerId: input.mcpServerId, leaseMs: input.leaseMs })
      return options.claimable ? options.claimable(input.mcpServerId) : true
    },
    async requeueServer() {},
    async hasSyncedCatalogue() {
      return false
    },
    async recordAudit(entry) {
      audits.push(entry)
    },
  }

  return {
    dependencies: {
      store,
      now: () => NOW,
      runDiscovery: async (request) => {
        requests.push(request)
        return options.outcome ? options.outcome(request.serverId) : syncedOutcome()
      },
    },
    harness: { store, requests, claims, audits, listQueries },
  }
}

describe("mcp-discovery-scheduler — a configured server is listed without anybody pressing a button", () => {
  test("a due server is discovered", async () => {
    const { dependencies, harness: h } = harness({})
    const result = await sweepMcpDiscovery(dependencies)
    expect(result.claimed).toBe(1)
    expect(result.synced).toBe(1)
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].serverId).toBe(SERVER_ID)
    expect(h.requests[0].tenantId).toBe(TENANT)
  })

  test("every server the sweep finds is attempted, not only the first", async () => {
    const { dependencies, harness: h } = harness({
      due: [dueServer(), dueServer({ mcpServerId: OTHER_SERVER_ID, serverName: "Beta" })],
    })
    const result = await sweepMcpDiscovery(dependencies)
    expect(result.claimed).toBe(2)
    expect(h.requests.map((request) => request.serverId)).toEqual([SERVER_ID, OTHER_SERVER_ID])
  })

  test("the sweep asks for a bounded page, so one tick cannot fan out to every endpoint", async () => {
    const { dependencies, harness: h } = harness({})
    await sweepMcpDiscovery(dependencies)
    expect(h.listQueries[0].limit).toBe(MCP_DISCOVERY_SWEEP_BATCH)
    expect(h.listQueries[0].now).toBe(NOW)
  })
})

describe("mcp-discovery-scheduler — an automatic run can never borrow a human's credential", () => {
  test("the run is attributed to the service actor and is never interactive", async () => {
    const { dependencies, harness: h } = harness({})
    await sweepMcpDiscovery(dependencies)
    expect(h.requests[0].actor).toEqual({ userId: MCP_DISCOVERY_SERVICE_ACTOR_ID, email: "", isInteractive: false })
  })

  test("no observation credential is ever supplied", async () => {
    const { dependencies, harness: h } = harness({})
    await sweepMcpDiscovery(dependencies)
    expect(h.requests[0].observerAccessToken).toBeUndefined()
    expect(Object.keys(h.requests[0])).not.toContain("observerAccessToken")
  })

  test("a per-user OAuth server handed to the sweep is refused rather than probed", async () => {
    const { dependencies, harness: h } = harness({ due: [dueServer({ credentialMode: "per_user_oauth" })] })
    const result = await sweepMcpDiscovery(dependencies)
    expect(h.requests).toHaveLength(0)
    expect(h.claims).toHaveLength(0)
    expect(result.skipped).toBe(1)
  })

  test("an unimplemented credential mode handed to the sweep is refused rather than probed", async () => {
    const { dependencies, harness: h } = harness({ due: [dueServer({ credentialMode: "identity_forward" })] })
    await sweepMcpDiscovery(dependencies)
    expect(h.requests).toHaveLength(0)
  })
})

describe("mcp-discovery-scheduler — one endpoint, one call", () => {
  test("a claim another console instance already took skips the run", async () => {
    const { dependencies, harness: h } = harness({ claimable: () => false })
    const result = await sweepMcpDiscovery(dependencies)
    expect(h.requests).toHaveLength(0)
    expect(result.claimed).toBe(0)
    expect(result.skipped).toBe(1)
  })

  test("the claim is taken before the outbound call, not after", async () => {
    const order: string[] = []
    const { dependencies } = harness({})
    const store: McpDiscoveryScheduleStore = {
      ...dependencies.store,
      async claimServer() {
        order.push("claim")
        return true
      },
    }
    await sweepMcpDiscovery({
      ...dependencies,
      store,
      runDiscovery: async () => {
        order.push("list")
        return syncedOutcome()
      },
    })
    expect(order).toEqual(["claim", "list"])
  })

  test("one server throwing does not abandon the rest of the sweep", async () => {
    const { dependencies, harness: h } = harness({
      due: [dueServer(), dueServer({ mcpServerId: OTHER_SERVER_ID, serverName: "Beta" })],
      outcome: async (serverId) => {
        if (serverId === SERVER_ID) throw new Error("socket closed")
        return syncedOutcome()
      },
    })
    const result = await sweepMcpDiscovery(dependencies)
    expect(result.failed).toBe(1)
    expect(result.synced).toBe(1)
    expect(h.requests).toHaveLength(2)
  })
})

describe("mcp-discovery-scheduler — failed and changed runs are recorded on the audit trail", () => {
  test("a failed run is recorded on the audit trail with its reason", async () => {
    const { dependencies, harness: h } = harness({
      outcome: async () =>
        syncedOutcome({ status: "error", error: { code: "unreachable", message: "Could not reach the MCP endpoint" } }),
    })
    await sweepMcpDiscovery(dependencies)
    expect(h.audits).toHaveLength(1)
    expect(h.audits[0].discoveryStatus).toBe("error")
    expect(h.audits[0].errorCode).toBe("unreachable")
    expect(h.audits[0].mcpServerId).toBe(SERVER_ID)
    expect(h.audits[0].trigger).toBe("scheduled")
  })

  test("a run that changed the catalogue is recorded", async () => {
    const { dependencies, harness: h } = harness({ outcome: async () => syncedOutcome({ added: ["search"] }) })
    await sweepMcpDiscovery(dependencies)
    expect(h.audits).toHaveLength(1)
    expect(h.audits[0].added).toBe(1)
  })

  test("a run that changed nothing is not audited, so the trail stays readable", async () => {
    const { dependencies, harness: h } = harness({})
    await sweepMcpDiscovery(dependencies)
    expect(h.audits).toHaveLength(0)
  })

  test("a thrown error is audited too, rather than disappearing", async () => {
    const { dependencies, harness: h } = harness({
      outcome: async () => {
        throw new Error("socket closed")
      },
    })
    await sweepMcpDiscovery(dependencies)
    expect(h.audits).toHaveLength(1)
    expect(h.audits[0].discoveryStatus).toBe("error")
  })

  test("the audit predicate keeps successes quiet and every failure loud", () => {
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome())).toBe(false)
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome({ added: ["a"] }))).toBe(true)
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome({ removed: ["a"] }))).toBe(true)
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome({ definitionDrift: ["a"] }))).toBe(true)
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome({ descriptionDrift: ["a"] }))).toBe(true)
    expect(
      automaticDiscoveryIsWorthAuditing(syncedOutcome({ rejected: [{ toolName: "a", reason: "oversize" }] })),
    ).toBe(true)
    expect(automaticDiscoveryIsWorthAuditing(syncedOutcome({ truncated: true }))).toBe(true)
    expect(
      automaticDiscoveryIsWorthAuditing(
        syncedOutcome({ status: "awaiting_credential", error: { code: "auth_required", message: "x" } }),
      ),
    ).toBe(true)
  })
})

describe("mcp-discovery-scheduler — an automatic run can add a tool and can widen nothing", () => {
  function ingestHarness(existing: McpExistingToolRow[], discovered: string[]) {
    const plans: McpToolIngestPlan[] = []
    const store: McpDiscoveryStore = {
      async loadServer() {
        return {
          id: SERVER_ID,
          tenantId: TENANT,
          slug: "acme",
          name: "Acme",
          type: "remote",
          url: "https://mcp.acme.example/mcp",
          enabled: true,
          credentialMode: "tenant_shared",
          headersEnc: null,
          connectTimeoutMs: 30_000,
        }
      },
      async loadHeaders() {
        return {}
      },
      async loadExistingTools() {
        return existing
      },
      async resolveObserverUserId() {
        return null
      },
      async applyToolPlan(input) {
        plans.push(input.plan)
      },
      async upsertDiscoveryRecord() {
        return { catalogueVersion: 9 }
      },
      async upsertAuthorizationServer() {},
    }
    return {
      plans,
      dependencies: {
        store,
        now: () => NOW,
        listTools: async () => ({
          tools: discovered.map((name) => ({ name, description: "d", inputSchema: { type: "object" } })),
          protocolVersion: "2025-11-25",
          serverInfo: null,
          instructions: null,
          capabilities: {},
          truncated: false,
        }),
        discoverAuthorization: async () => ({ prm: null, authorizationServer: null, error: null }),
      },
    }
  }

  function existingTool(overrides: Partial<McpExistingToolRow>): McpExistingToolRow {
    return {
      id: "e0000000-0000-1000-8000-000000000001",
      toolName: "search",
      definitionHash: "1".repeat(64),
      descriptionHash: "2".repeat(64),
      approvedDefinitionHash: "1".repeat(64),
      approvalState: "approved",
      removedAt: null,
      ...overrides,
    }
  }

  test("a blocked tool stays blocked when the sweep sees it again", async () => {
    const { dependencies, plans } = ingestHarness(
      [existingTool({ approvalState: "blocked", approvedDefinitionHash: null })],
      ["search"],
    )
    const { dependencies: sweepDeps, harness: h } = harness({})
    await sweepMcpDiscovery({
      ...sweepDeps,
      runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }),
    })
    expect(h.requests).toHaveLength(0)
    expect(plans[0].updates).toHaveLength(1)
    expect(plans[0].updates[0].approvalState).toBe("blocked")
    expect(plans[0].updates[0].approvedDefinitionHash).toBeNull()
  })

  test("a tool an administrator put back to pending stays pending", async () => {
    const { dependencies, plans } = ingestHarness(
      [existingTool({ approvalState: "pending", approvedDefinitionHash: null })],
      ["search"],
    )
    const { dependencies: sweepDeps } = harness({})
    await sweepMcpDiscovery({ ...sweepDeps, runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }) })
    expect(plans[0].updates[0].approvalState).toBe("pending")
  })

  test("a withdrawn tool stays withdrawn", async () => {
    const { dependencies, plans } = ingestHarness(
      [existingTool({ approvalState: "withdrawn", approvedDefinitionHash: null })],
      ["search"],
    )
    const { dependencies: sweepDeps } = harness({})
    await sweepMcpDiscovery({ ...sweepDeps, runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }) })
    expect(plans[0].updates[0].approvalState).toBe("withdrawn")
  })

  test("a blocked tool that vanished and came back is still blocked", async () => {
    const { dependencies, plans } = ingestHarness(
      [existingTool({ approvalState: "blocked", approvedDefinitionHash: null, removedAt: NOW })],
      ["search"],
    )
    const { dependencies: sweepDeps } = harness({})
    await sweepMcpDiscovery({ ...sweepDeps, runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }) })
    expect(plans[0].updates[0].approvalState).toBe("blocked")
    expect(plans[0].added).toEqual(["search"])
  })

  test("a newly discovered tool is still approved on arrival with its own hash pinned", async () => {
    const { dependencies, plans } = ingestHarness([], ["search"])
    const { dependencies: sweepDeps } = harness({})
    await sweepMcpDiscovery({ ...sweepDeps, runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }) })
    expect(plans[0].inserts).toHaveLength(1)
    expect(plans[0].inserts[0].approvalState).toBe("approved")
    expect(plans[0].inserts[0].approvedDefinitionHash).toBe(plans[0].inserts[0].definitionHash)
  })

  test("a previously approved tool whose definition moved is withheld as drifted, not re-approved", async () => {
    const { dependencies, plans } = ingestHarness(
      [existingTool({ approvedDefinitionHash: "9".repeat(64) })],
      ["search"],
    )
    const { dependencies: sweepDeps } = harness({})
    await sweepMcpDiscovery({ ...sweepDeps, runDiscovery: (request) => runMcpDiscovery({ ...request, dependencies }) })
    expect(plans[0].updates[0].approvalState).toBe("drifted")
  })
})

describe("mcp-discovery-scheduler — the sweep writes nothing that grants access", () => {
  const dir = (import.meta as ImportMeta & { dir: string }).dir
  const scheduler = readFileSync(join(dir, "mcp-discovery-scheduler.ts"), "utf8")
  const scheduleStore = readFileSync(join(dir, "mcp-discovery-schedule-store.ts"), "utf8")

  test("neither the scheduler nor its store touches a grant table", () => {
    for (const source of [scheduler, scheduleStore]) {
      expect(source).not.toContain("mcpToolGrantTable")
      expect(source).not.toContain("mcpServerGrantTable")
      expect(source).not.toContain("mcp_tool_grant")
      expect(source).not.toContain("mcp_server_grant")
    }
  })

  test("neither writes an approval state", () => {
    for (const source of [scheduler, scheduleStore]) {
      expect(source).not.toContain("approvalState:")
      expect(source).not.toContain("approvedDefinitionHash")
      expect(source).not.toMatch(/update\(mcpToolTable\)/)
    }
  })

  test("the scheduler can be disabled without a code change, like every other scheduler here", () => {
    expect(scheduler).toContain("if (!mcpAutomaticDiscoveryEnabled()) return")
    const cadence = readFileSync(
      join((import.meta as ImportMeta & { dir: string }).dir, "mcp-discovery-cadence.ts"),
      "utf8",
    )
    expect(cadence).toContain('process.env.MCP_DISCOVERY_SCHEDULER_ENABLED !== "false"')
  })

  test("the scheduler never reaches for a request-scoped credential", () => {
    expect(scheduler).not.toContain("observerAccessToken")
    expect(scheduler).toContain("isInteractive: false")
  })

  test("the sweep is started at boot, beside every other scheduler in this console", () => {
    const hooks = readFileSync(join(dir, "../../hooks.server.ts"), "utf8")
    const startup = readFileSync(join(dir, "startup-tasks.ts"), "utf8")
    expect(hooks).toContain(
      'import { runBootMigrations, runStartupTasks, startBackgroundJobs } from "#lib/server/startup-tasks.ts"',
    )
    expect(hooks).toMatch(/^startBackgroundJobs\(\)$/m)
    expect(startup).toContain('import { startMcpDiscoveryScheduler } from "#lib/server/mcp-discovery-scheduler.ts"')
    const backgroundJobs = startup.slice(startup.indexOf("export function startBackgroundJobs(): void {"))
    expect(backgroundJobs).toMatch(/^ {2}startMcpDiscoveryScheduler\(\)$/m)
    expect(backgroundJobs).toMatch(/^ {2}void startEvaluationSchedulers\(\)$/m)
  })

  test("the due query only offers credential modes the console holds a credential for", () => {
    expect(scheduleStore).toContain("MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES")
    expect(scheduleStore).toMatch(/eq\(mcpServerTable\.enabled, true\)/)
    expect(scheduleStore).toMatch(/mcpServerTable\.approvalState, "approved"/)
  })
})
