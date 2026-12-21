import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { INTEGRATION_IDP_PREFIX } from "./service-principal"

export { INTEGRATION_IDP_PREFIX }
export const INTEGRATION_AGENT_TYPE = "integration"
export const INTEGRATION_AGENT_VERSION = "gateway"
export const INTEGRATION_AUTH_SOURCE = "integration"

export function isIntegrationServiceUser(user: { idpUserId: string }): boolean {
  return user.idpUserId.startsWith(INTEGRATION_IDP_PREFIX)
}

export function isIntegrationAgentType(agentType: string): boolean {
  return agentType === INTEGRATION_AGENT_TYPE
}

export function fleetHostnameFromIntegrationLabel(label: string): string {
  return label.slice(0, 255)
}

export async function createIntegrationAgentRegistration(params: {
  tenantId: string
  userId: string
  label: string
}): Promise<string> {
  const [row] = await db()
    .insert(agentRegistrationTable)
    .values({
      tenantId: params.tenantId,
      userId: params.userId,
      hostname: fleetHostnameFromIntegrationLabel(params.label),
      agentVersion: INTEGRATION_AGENT_VERSION,
      agentType: INTEGRATION_AGENT_TYPE,
      sessionCount: 0,
      uptimeSeconds: 0,
      lastHeartbeatAt: new Date(),
    })
    .returning({ id: agentRegistrationTable.id })

  return row!.id
}

export async function touchIntegrationAgentHeartbeat(agentRegistrationId: string): Promise<void> {
  await db()
    .update(agentRegistrationTable)
    .set({ lastHeartbeatAt: new Date() })
    .where(
      and(
        eq(agentRegistrationTable.id, agentRegistrationId),
        eq(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
}

export async function clearIntegrationAgentHeartbeat(agentRegistrationId: string): Promise<void> {
  await db()
    .update(agentRegistrationTable)
    .set({ lastHeartbeatAt: null })
    .where(
      and(
        eq(agentRegistrationTable.id, agentRegistrationId),
        eq(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
}

export async function updateIntegrationAgentUserId(agentRegistrationId: string, userId: string): Promise<void> {
  await db()
    .update(agentRegistrationTable)
    .set({ userId })
    .where(
      and(
        eq(agentRegistrationTable.id, agentRegistrationId),
        eq(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
}

export async function updateIntegrationAgentHostname(agentRegistrationId: string, label: string): Promise<void> {
  await db()
    .update(agentRegistrationTable)
    .set({ hostname: fleetHostnameFromIntegrationLabel(label) })
    .where(
      and(
        eq(agentRegistrationTable.id, agentRegistrationId),
        eq(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
}

export async function resolveIntegrationAgentForUsage(params: {
  tenantId: string
  userId: string
  agentId: string
}): Promise<string | null> {
  const [row] = await db()
    .select({ id: agentRegistrationTable.id })
    .from(agentRegistrationTable)
    .where(
      and(
        eq(agentRegistrationTable.id, params.agentId),
        eq(agentRegistrationTable.tenantId, params.tenantId),
        eq(agentRegistrationTable.userId, params.userId),
        eq(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
    .limit(1)

  return row?.id ?? null
}
