import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { agentRegistrationTable, userTable } from "#schema"
import type { AgentUpdateStatus } from "#lib/agent-update-status.ts"
import { agentHeartbeatStatus, type AgentFleetStatus } from "#lib/utils/agent-fleet-status.ts"
import { REQUIRED_ENGINE_CONTRACT, SUPPORTED_ENGINE_CONTRACT, consoleBaseline } from "#lib/server/agent-update-status.ts"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import { recentCompatibilitySignals, signalMatchesRegistration } from "#lib/server/client-compatibility-signals.ts"
import { rateRegistration } from "#lib/server/fleet-compatibility.ts"

export const AgentRegistrationId = z.string().uuid()

export interface AgentFleetDetail {
  readonly id: string
  readonly userId: string
  readonly enrollmentActivationId: string | null
  readonly userDisplayName: string | null
  readonly userEmail: string | null
  readonly hostname: string
  readonly machineUpn: string | null
  readonly agentType: string
  readonly agentVersion: string
  readonly engineVersion: string | null
  readonly configStatus: string | null
  readonly configContract: number | null
  readonly requiredContract: number
  readonly supportedContract: number
  readonly consoleVersion: string
  readonly consoleSignals: ReadonlyArray<{ readonly reason: string; readonly lastSeenAt: string }>
  readonly updateStatus: AgentUpdateStatus | null
  readonly heartbeatStatus: AgentFleetStatus
  readonly sessionCount: number
  readonly uptimeSeconds: number
  readonly upnMismatch: boolean
  readonly lastHeartbeatAt: string | null
  readonly revokedAt: string | null
  readonly createdAt: string
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return new Date(value).toISOString()
}

async function selectAgentRow(tenantId: string, agentId: string) {
  const [agent] = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({
        id: agentRegistrationTable.id,
        userId: agentRegistrationTable.userId,
        enrollmentActivationId: agentRegistrationTable.enrollmentActivationId,
        userDisplayName: userTable.displayName,
        userEmail: userTable.email,
        hostname: agentRegistrationTable.hostname,
        machineUpn: agentRegistrationTable.machineUpn,
        agentType: agentRegistrationTable.agentType,
        agentVersion: agentRegistrationTable.agentVersion,
        engineVersion: agentRegistrationTable.engineVersion,
        configStatus: agentRegistrationTable.configStatus,
        configContract: agentRegistrationTable.configContract,
        sessionCount: agentRegistrationTable.sessionCount,
        uptimeSeconds: agentRegistrationTable.uptimeSeconds,
        upnMismatch: agentRegistrationTable.upnMismatch,
        lastHeartbeatAt: agentRegistrationTable.lastHeartbeatAt,
        revokedAt: agentRegistrationTable.revokedAt,
        createdAt: agentRegistrationTable.createdAt,
      })
      .from(agentRegistrationTable)
      .leftJoin(userTable, eq(agentRegistrationTable.userId, userTable.id))
      .where(and(eq(agentRegistrationTable.id, agentId), eq(agentRegistrationTable.tenantId, tenantId)))
      .limit(1),
  )
  return agent
}

export async function loadAgentFleetDetail(tenantId: string, agentId: string): Promise<AgentFleetDetail | null> {
  const agent = await selectAgentRow(tenantId, agentId)
  if (!agent) return null
  const now = nowMs()
  const consoleVersion = resolveAdminConsoleVersion()
  const reported = {
    userId: agent.userId,
    agentType: agent.agentType,
    agentVersion: agent.agentVersion,
    engineVersion: agent.engineVersion ?? null,
    configStatus: agent.configStatus ?? null,
    configContract: agent.configContract ?? null,
  }
  const signals = await recentCompatibilitySignals(tenantId, new Date(now))
  const matching = signals.filter((signal) => signalMatchesRegistration(signal, reported))
  const { configStatus, configContract } = reported
  return {
    id: agent.id,
    userId: agent.userId,
    enrollmentActivationId: agent.enrollmentActivationId ?? null,
    userDisplayName: agent.userDisplayName ?? null,
    userEmail: agent.userEmail ?? null,
    hostname: agent.hostname,
    machineUpn: agent.machineUpn ?? null,
    agentType: agent.agentType,
    agentVersion: agent.agentVersion,
    engineVersion: agent.engineVersion ?? null,
    configStatus,
    configContract,
    requiredContract: REQUIRED_ENGINE_CONTRACT,
    supportedContract: SUPPORTED_ENGINE_CONTRACT,
    consoleVersion,
    consoleSignals: matching.map((signal) => ({ reason: signal.reason, lastSeenAt: signal.lastSeenAt })),
    updateStatus: rateRegistration(reported, signals, consoleBaseline(consoleVersion)),
    heartbeatStatus: agentHeartbeatStatus(agent.lastHeartbeatAt, now),
    sessionCount: agent.sessionCount,
    uptimeSeconds: agent.uptimeSeconds,
    upnMismatch: agent.upnMismatch,
    lastHeartbeatAt: isoOrNull(agent.lastHeartbeatAt),
    revokedAt: isoOrNull(agent.revokedAt),
    createdAt: new Date(agent.createdAt).toISOString(),
  }
}
