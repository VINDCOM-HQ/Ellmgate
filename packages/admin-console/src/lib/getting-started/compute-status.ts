import { and, eq, isNotNull, sql } from "drizzle-orm"
import { db } from "#db"
import {
  agentPersonaTable,
  agentRegistrationTable,
  llmConfigTable,
  mcpServerTable,
  policyTable,
  roleTable,
  tenantTable,
} from "#schema"
import { validateConsoleAssistantPersona } from "#lib/server/assistant-persona.ts"
import { getEffectiveLicense } from "#lib/server/license-enforcement.ts"
import {
  buildGettingStartedPayload,
  filterGettingStartedTasks,
  type GettingStartedResponse,
} from "#lib/getting-started/tasks.ts"
import {
  loadGettingStartedUserState,
  syncGettingStartedTaskProgress,
  clearGettingStartedChecklistDismissedForTenant,
  type GettingStartedUserState,
} from "#lib/getting-started/sync-progress.ts"

export type ComputeGettingStartedOptions = {
  dbUserId?: string
}

export type GettingStartedStatus = GettingStartedResponse["data"]

export async function loadGettingStartedCompletionFlags(tenantId: string): Promise<Record<string, boolean>> {
  const [enabledModelCount, enabledPersonaCount, roleCount, policyCount, connectedAgentCount, mcpCount, tenantRow] =
    await Promise.all([
      countEnabledModels(tenantId),
      countEnabledPersonas(tenantId),
      countRoles(tenantId),
      countPolicies(tenantId),
      countEverConnectedAgents(tenantId),
      countMcpServers(tenantId),
      loadTenantConsoleAssistant(tenantId),
    ])

  const consoleAssistantComplete = await isConsoleAssistantConfigured(tenantId, tenantRow)
  const communityLicenseComplete = await isCommunityLicenseActivated(tenantId)

  return {
    "community-license": communityLicenseComplete,
    models: enabledModelCount > 0,
    personas: enabledPersonaCount > 0,
    roles: roleCount > 0,
    policies: policyCount > 0,
    agents: connectedAgentCount > 0,
    "console-assistant": consoleAssistantComplete,
    mcp: mcpCount > 0,
  }
}

async function countEnabledModels(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(llmConfigTable)
    .where(and(eq(llmConfigTable.tenantId, tenantId), eq(llmConfigTable.enabled, true)))
  return row?.count ?? 0
}

async function countEnabledPersonas(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.enabled, true)))
  return row?.count ?? 0
}

async function countRoles(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(roleTable)
    .where(eq(roleTable.tenantId, tenantId))
  return row?.count ?? 0
}

async function countPolicies(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
  return row?.count ?? 0
}

async function countEverConnectedAgents(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(agentRegistrationTable)
    .where(and(eq(agentRegistrationTable.tenantId, tenantId), isNotNull(agentRegistrationTable.lastHeartbeatAt)))
  return row?.count ?? 0
}

async function countMcpServers(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(mcpServerTable)
    .where(eq(mcpServerTable.tenantId, tenantId))
  return row?.count ?? 0
}

async function loadTenantConsoleAssistant(
  tenantId: string,
): Promise<{ consoleAssistantPersonaName: string | null } | undefined> {
  const [tenant] = await db()
    .select({ consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return tenant
}

async function isConsoleAssistantConfigured(
  tenantId: string,
  tenantRow: { consoleAssistantPersonaName: string | null } | undefined,
): Promise<boolean> {
  const personaName = tenantRow?.consoleAssistantPersonaName?.trim()
  if (!personaName) return false
  const validation = await validateConsoleAssistantPersona(tenantId, personaName)
  return validation.ok
}

async function isCommunityLicenseActivated(tenantId: string): Promise<boolean> {
  const license = await getEffectiveLicense(tenantId)
  return license.licensed
}

export async function syncGettingStartedAfterLicenseActivation(tenantId: string, dbUserId?: string): Promise<void> {
  const inferred = await loadGettingStartedCompletionFlags(tenantId)
  await syncGettingStartedTaskProgress(tenantId, inferred, dbUserId)
}

export async function resetGettingStartedAfterLicenseDeactivation(tenantId: string, dbUserId?: string): Promise<void> {
  const inferred = await loadGettingStartedCompletionFlags(tenantId)
  await syncGettingStartedTaskProgress(tenantId, inferred, dbUserId)
  await clearGettingStartedChecklistDismissedForTenant(tenantId)
}

export async function computeGettingStartedStatus(
  tenantId: string,
  permissionFlags: Record<string, boolean>,
  options: ComputeGettingStartedOptions = {},
): Promise<GettingStartedStatus> {
  const visibleTasks = filterGettingStartedTasks(permissionFlags)
  const inferred = await loadGettingStartedCompletionFlags(tenantId)
  const completion = await syncGettingStartedTaskProgress(tenantId, inferred, options.dbUserId)
  const userState = await resolveGettingStartedUserState(tenantId, options.dbUserId)
  return {
    ...buildGettingStartedPayload(visibleTasks, completion),
    userState,
  }
}

async function resolveGettingStartedUserState(tenantId: string, dbUserId?: string): Promise<GettingStartedUserState> {
  if (!dbUserId) {
    return { checklistDismissed: false }
  }
  return loadGettingStartedUserState(tenantId, dbUserId)
}
