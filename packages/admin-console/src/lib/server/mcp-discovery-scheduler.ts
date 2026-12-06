import type { McpCredentialMode, McpDiscoveryStatus } from "#schema"
import { logger } from "./server-logger"
import {
  MCP_DISCOVERY_CLAIM_LEASE_MS,
  MCP_DISCOVERY_SWEEP_BATCH,
  MCP_DISCOVERY_SWEEP_INTERVAL_MS,
  consoleCanDiscoverMcpCredentialMode,
  mcpAutomaticDiscoveryEnabled,
} from "./mcp-discovery-cadence"
import { runMcpDiscovery, type McpDiscoveryOutcome, type McpDiscoveryRequest } from "./mcp-discovery"
import { createMcpDiscoveryScheduleStore } from "./mcp-discovery-schedule-store"

export const MCP_DISCOVERY_SERVICE_ACTOR_ID = "00000000-0000-0000-0000-000000000000"

export type McpDiscoveryTrigger = "scheduled" | "saved"

export interface McpDiscoveryDueServer {
  readonly tenantId: string
  readonly mcpServerId: string
  readonly serverName: string
  readonly credentialMode: McpCredentialMode
  readonly consecutiveFailureCount: number
}

export interface McpDiscoveryAuditEntry {
  readonly tenantId: string
  readonly actorId: string
  readonly mcpServerId: string
  readonly trigger: McpDiscoveryTrigger
  readonly discoveryStatus: McpDiscoveryStatus
  readonly added: number
  readonly removed: number
  readonly definitionDrift: number
  readonly descriptionDrift: number
  readonly rejected: number
  readonly truncated: boolean
  readonly consecutiveFailureCount: number
  readonly errorCode: string | null
}

export interface McpDiscoveryScheduleStore {
  listDueServers(input: { now: Date; limit: number }): Promise<McpDiscoveryDueServer[]>
  claimServer(input: { tenantId: string; mcpServerId: string; now: Date; leaseMs: number }): Promise<boolean>
  requeueServer(input: { tenantId: string; mcpServerId: string; now: Date }): Promise<void>
  hasSyncedCatalogue(input: { tenantId: string; mcpServerId: string }): Promise<boolean>
  recordAudit(entry: McpDiscoveryAuditEntry): Promise<void>
}

export interface McpDiscoverySweepDependencies {
  readonly store: McpDiscoveryScheduleStore
  readonly now: () => Date
  readonly runDiscovery: (request: McpDiscoveryRequest) => Promise<McpDiscoveryOutcome>
  readonly limit: number
}

export interface McpDiscoverySweepResult {
  readonly considered: number
  readonly claimed: number
  readonly synced: number
  readonly failed: number
  readonly skipped: number
}

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
  sweepInFlight: boolean
}

const state: SchedulerState = {
  intervalId: null,
  isRunning: false,
  sweepInFlight: false,
}

function defaultDependencies(): McpDiscoverySweepDependencies {
  return {
    store: createMcpDiscoveryScheduleStore(),
    now: () => new Date(),
    runDiscovery: runMcpDiscovery,
    limit: MCP_DISCOVERY_SWEEP_BATCH,
  }
}

export function automaticDiscoveryIsWorthAuditing(outcome: McpDiscoveryOutcome): boolean {
  if (outcome.error !== null || outcome.status !== "synced") return true
  return (
    outcome.added.length > 0 ||
    outcome.removed.length > 0 ||
    outcome.definitionDrift.length > 0 ||
    outcome.descriptionDrift.length > 0 ||
    outcome.rejected.length > 0 ||
    outcome.truncated
  )
}

function auditEntry(input: {
  server: McpDiscoveryDueServer
  trigger: McpDiscoveryTrigger
  outcome: McpDiscoveryOutcome
}): McpDiscoveryAuditEntry {
  return {
    tenantId: input.server.tenantId,
    actorId: MCP_DISCOVERY_SERVICE_ACTOR_ID,
    mcpServerId: input.server.mcpServerId,
    trigger: input.trigger,
    discoveryStatus: input.outcome.status,
    added: input.outcome.added.length,
    removed: input.outcome.removed.length,
    definitionDrift: input.outcome.definitionDrift.length,
    descriptionDrift: input.outcome.descriptionDrift.length,
    rejected: input.outcome.rejected.length,
    truncated: input.outcome.truncated,
    consecutiveFailureCount: input.server.consecutiveFailureCount,
    errorCode: input.outcome.error?.code ?? null,
  }
}

function unreachableOutcome(): McpDiscoveryOutcome {
  return {
    status: "error",
    catalogueVersion: 0,
    catalogueHash: null,
    added: [],
    removed: [],
    notObserved: [],
    definitionDrift: [],
    descriptionDrift: [],
    rejected: [],
    flaggedDescriptions: [],
    unchanged: 0,
    truncated: false,
    observedByUserId: null,
    discoveryCredentialMode: "none",
    authorizationServer: null,
    error: { code: "unreachable", message: "Could not reach the MCP endpoint" },
  }
}

async function recordAudit(store: McpDiscoveryScheduleStore, entry: McpDiscoveryAuditEntry): Promise<void> {
  try {
    await store.recordAudit(entry)
  } catch (error) {
    logger.error("mcp discovery audit write failed", {
      mcpServerId: entry.mcpServerId,
      error: error,
    })
  }
}

export async function sweepMcpDiscovery(
  overrides: Partial<McpDiscoverySweepDependencies> = {},
): Promise<McpDiscoverySweepResult> {
  const dependencies: McpDiscoverySweepDependencies = { ...defaultDependencies(), ...overrides }
  const { store } = dependencies
  const now = dependencies.now()

  const due = await store.listDueServers({ now, limit: dependencies.limit })

  let claimed = 0
  let synced = 0
  let failed = 0
  let skipped = 0

  for (const server of due) {
    if (!consoleCanDiscoverMcpCredentialMode(server.credentialMode)) {
      skipped += 1
      continue
    }

    const won = await store.claimServer({
      tenantId: server.tenantId,
      mcpServerId: server.mcpServerId,
      now,
      leaseMs: MCP_DISCOVERY_CLAIM_LEASE_MS,
    })
    if (!won) {
      skipped += 1
      continue
    }
    claimed += 1

    let outcome: McpDiscoveryOutcome
    try {
      outcome = await dependencies.runDiscovery({
        tenantId: server.tenantId,
        serverId: server.mcpServerId,
        actor: { userId: MCP_DISCOVERY_SERVICE_ACTOR_ID, email: "", isInteractive: false },
      })
    } catch (error) {
      failed += 1
      logger.error("mcp discovery sweep run failed", {
        mcpServerId: server.mcpServerId,
        error: error,
      })
      await recordAudit(store, auditEntry({ server, trigger: "scheduled", outcome: unreachableOutcome() }))
      continue
    }

    if (outcome.status === "synced" && outcome.error === null) synced += 1
    else failed += 1

    if (automaticDiscoveryIsWorthAuditing(outcome)) {
      await recordAudit(store, auditEntry({ server, trigger: "scheduled", outcome }))
    }
  }

  return { considered: due.length, claimed, synced, failed, skipped }
}

async function runSweep(): Promise<void> {
  if (state.sweepInFlight) return
  state.sweepInFlight = true
  try {
    await sweepMcpDiscovery()
  } finally {
    state.sweepInFlight = false
  }
}

export function startMcpDiscoveryScheduler(intervalMs: number = MCP_DISCOVERY_SWEEP_INTERVAL_MS): void {
  if (!mcpAutomaticDiscoveryEnabled()) return
  if (state.isRunning) return

  state.isRunning = true

  runSweep().catch((error) => {
    logger.error("mcp discovery scheduler initial run failed", {
      error: error,
    })
  })

  state.intervalId = setInterval(() => {
    runSweep().catch((error) => {
      logger.error("mcp discovery scheduler run failed", {
        error: error,
      })
    })
  }, intervalMs)
}

export function stopMcpDiscoveryScheduler(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
  state.sweepInFlight = false
}
