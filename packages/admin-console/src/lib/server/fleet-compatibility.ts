import { and, desc, eq, gt } from "drizzle-orm"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import { db, withTenantDbTransaction } from "#db"
import { agentRegistrationTable, gatewayDeviceHeartbeatTable } from "#schema"
import { summarizeAgentUpdates, type AgentUpdateStatus, type AgentUpdateSummary } from "#lib/agent-update-status.ts"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import {
  SUPPORTED_ENGINE_CONTRACT,
  agentUpdateStatus,
  consoleBaseline,
  gatewayUpdateStatus,
  type ConsoleBaseline,
  type GatewayUpdateStatus,
} from "#lib/server/agent-update-status.ts"
import {
  hasMatchingSignal,
  recentCompatibilitySignals,
  type CompatibilitySignal,
} from "#lib/server/client-compatibility-signals.ts"

export const GATEWAY_VERSION_WINDOW_MS = 24 * 3_600_000
export const GATEWAYS_LISTED = 64

export interface RateableRegistration {
  readonly userId: string
  readonly agentType: string
  readonly agentVersion: string | null
  readonly engineVersion: string | null
  readonly configStatus: string | null
  readonly configContract: number | null
}

export function rateRegistration(
  registration: RateableRegistration,
  signals: readonly CompatibilitySignal[],
  baseline: ConsoleBaseline,
): AgentUpdateStatus | null {
  return agentUpdateStatus(
    { ...registration, consoleSignal: hasMatchingSignal(signals, registration) },
    baseline,
  )
}

export interface FleetGateway {
  readonly instanceId: string
  readonly version: string
  readonly status: GatewayUpdateStatus
  readonly lastSeenAt: string
}

export interface FleetSignal {
  readonly source: CompatibilitySignal["source"]
  readonly reason: string
  readonly agentType: string | null
  readonly clientVersion: string | null
  readonly seenCount: number
  readonly lastSeenAt: string
}

export interface FleetCompatibility {
  readonly adminConsole: {
    readonly version: string
    readonly comparable: boolean
    readonly consoleContract: number
    readonly engineContract: number
  }
  readonly gateways: readonly FleetGateway[]
  readonly clients: AgentUpdateSummary
  readonly signals: readonly FleetSignal[]
}

export async function recentGatewayVersions(
  tenantId: string,
  now: Date,
): Promise<Array<{ instanceId: string; version: string; lastSeenAt: string }>> {
  const h = gatewayDeviceHeartbeatTable
  const rows = await db()
    .selectDistinctOn([h.instanceId], {
      instanceId: h.instanceId,
      gatewayVersion: h.gatewayVersion,
      lastSeenAt: h.lastSeenAt,
    })
    .from(h)
    .where(and(eq(h.tenantId, tenantId), gt(h.lastSeenAt, new Date(now.getTime() - GATEWAY_VERSION_WINDOW_MS))))
    .orderBy(h.instanceId, desc(h.lastSeenAt))
    .limit(GATEWAYS_LISTED)
  return rows.map((row) => ({
    instanceId: row.instanceId,
    version: row.gatewayVersion,
    lastSeenAt: new Date(row.lastSeenAt).toISOString(),
  }))
}

async function tenantRegistrations(tenantId: string): Promise<RateableRegistration[]> {
  const rows = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({
        userId: agentRegistrationTable.userId,
        agentType: agentRegistrationTable.agentType,
        agentVersion: agentRegistrationTable.agentVersion,
        engineVersion: agentRegistrationTable.engineVersion,
        configStatus: agentRegistrationTable.configStatus,
        configContract: agentRegistrationTable.configContract,
      })
      .from(agentRegistrationTable)
      .where(eq(agentRegistrationTable.tenantId, tenantId)),
  )
  return rows.map((row) => ({
    userId: row.userId,
    agentType: row.agentType,
    agentVersion: row.agentVersion ?? null,
    engineVersion: row.engineVersion ?? null,
    configStatus: row.configStatus ?? null,
    configContract: row.configContract ?? null,
  }))
}

export async function loadFleetCompatibility(tenantId: string, now: Date): Promise<FleetCompatibility> {
  const rawVersion = resolveAdminConsoleVersion()
  const baseline = consoleBaseline(rawVersion)
  const [registrations, signals, gateways] = await Promise.all([
    tenantRegistrations(tenantId),
    recentCompatibilitySignals(tenantId, now),
    recentGatewayVersions(tenantId, now),
  ])
  const rated = registrations.map((registration) => ({
    updateStatus: rateRegistration(registration, signals, baseline),
  }))
  return {
    adminConsole: {
      version: rawVersion,
      comparable: baseline.version !== null,
      consoleContract: ConsoleContract.CURRENT,
      engineContract: SUPPORTED_ENGINE_CONTRACT,
    },
    gateways: gateways.map((gateway) => ({ ...gateway, status: gatewayUpdateStatus(gateway.version, baseline) })),
    clients: summarizeAgentUpdates(rated),
    signals: signals.map((signal) => ({
      source: signal.source,
      reason: signal.reason,
      agentType: signal.agentType,
      clientVersion: signal.clientVersion,
      seenCount: signal.seenCount,
      lastSeenAt: signal.lastSeenAt,
    })),
  }
}
